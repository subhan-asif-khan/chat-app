import { defineBackend } from '@aws-amplify/backend';
import { Duration } from 'aws-cdk-lib';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import { auth } from './auth/resource';
import { postConfirmation } from './auth/post-confirmation/resource';
import { data } from './data/resource';
import { roomsApi } from './functions/rooms-api/resource';
import { ALLOWED_ORIGINS, DEPLOYMENT_SUFFIX } from './origins';

const DASHBOARD_NAME = `chat-app-${DEPLOYMENT_SUFFIX}`;

const backend = defineBackend({
  auth,
  postConfirmation,
  data,
  roomsApi,
});

// No guest (unauthenticated) identities: every request needs a signed-in user.
backend.auth.resources.cfnResources.cfnIdentityPool.allowUnauthenticatedIdentities = false;

// The rooms API writes Room items directly (conditional put keeps slugs unique),
// and deletes a room's messages when an Admin deletes the room.
const roomTable = backend.data.resources.tables['Room'];
const messageTable = backend.data.resources.tables['Message'];
const roomsFn = backend.roomsApi.resources.lambda;
roomTable.grantReadWriteData(roomsFn);
messageTable.grantReadWriteData(roomsFn);
// grantReadWriteData on Amplify's table reference does not cover its GSIs; the purge queries one.
roomsFn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ['dynamodb:Query'],
    resources: [`${messageTable.tableArn}/index/*`],
  }),
);
backend.roomsApi.addEnvironment('ROOM_TABLE', roomTable.tableName);
backend.roomsApi.addEnvironment('MESSAGE_TABLE', messageTable.tableName);

// Keep Lambda logs for 30 days instead of forever.
for (const [id, fn] of [
  ['RoomsApiLogs', roomsFn],
  ['PostConfirmationLogs', backend.postConfirmation.resources.lambda],
] as const) {
  new logs.LogRetention(fn.stack, id, {
    logGroupName: `/aws/lambda/${fn.functionName}`,
    retention: logs.RetentionDays.ONE_MONTH,
  });
}

// ---------- REST API: API Gateway + Lambda, protected by Cognito ----------
const apiStack = backend.createStack('RoomsApiStack');
const accessLogs = new logs.LogGroup(apiStack, 'RestApiAccessLogs', {
  retention: logs.RetentionDays.ONE_MONTH,
});

const api = new apigateway.RestApi(apiStack, 'RoomsRestApi', {
  restApiName: 'chat-rooms-api',
  cloudWatchRole: true,
  deployOptions: {
    stageName: 'v1',
    throttlingRateLimit: 20,
    throttlingBurstLimit: 40,
    metricsEnabled: true,
    accessLogDestination: new apigateway.LogGroupLogDestination(accessLogs),
    accessLogFormat: apigateway.AccessLogFormat.jsonWithStandardFields(),
  },
  defaultCorsPreflightOptions: {
    allowOrigins: ALLOWED_ORIGINS,
    allowMethods: ['POST', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  },
});

// CORS headers on gateway-generated errors (e.g. 401 from the authorizer) so the browser can read them.
for (const [id, type] of [
  ['Default4xx', apigateway.ResponseType.DEFAULT_4XX],
  ['Default5xx', apigateway.ResponseType.DEFAULT_5XX],
] as const) {
  api.addGatewayResponse(id, {
    type,
    responseHeaders: { 'Access-Control-Allow-Origin': `'${ALLOWED_ORIGINS[0]}'` },
  });
}

const authorizer = new apigateway.CognitoUserPoolsAuthorizer(apiStack, 'CognitoAuthorizer', {
  cognitoUserPools: [backend.auth.resources.userPool],
});
const integration = new apigateway.LambdaIntegration(roomsFn);
const methodOptions = { authorizer, authorizationType: apigateway.AuthorizationType.COGNITO };
const rooms = api.root.addResource('rooms');
rooms.addMethod('POST', integration, methodOptions);
rooms.addResource('{slug}').addMethod('DELETE', integration, methodOptions);

// ---------- AppSync logging ----------
const { cfnGraphqlApi } = backend.data.resources.cfnResources;
const appSyncLogRole = new iam.Role(backend.data.stack, 'AppSyncLogRole', {
  assumedBy: new iam.ServicePrincipal('appsync.amazonaws.com'),
  managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSAppSyncPushToCloudWatchLogs')],
});
cfnGraphqlApi.logConfig = {
  cloudWatchLogsRoleArn: appSyncLogRole.roleArn,
  fieldLogLevel: 'ERROR',
  excludeVerboseContent: true,
};

// ---------- CloudWatch dashboard and alarm ----------
const monitoringStack = backend.createStack('MonitoringStack');
const confirmFn = backend.postConfirmation.resources.lambda;
const apiId = backend.data.resources.graphqlApi.apiId;
const period = Duration.minutes(5);

const appSyncMetric = (metricName: string, statistic = 'Sum') =>
  new cloudwatch.Metric({
    namespace: 'AWS/AppSync',
    metricName,
    dimensionsMap: { GraphQLAPIId: apiId },
    statistic,
    period,
  });

// Alarm on API 5XX responses: the Lambda catches its own errors and returns 500, so its Errors
// metric stays at 0 for handled failures (found while testing). 5XX counts both kinds.
const serverErrorAlarm = new cloudwatch.Alarm(monitoringStack, 'RoomsApi5xxErrors', {
  alarmName: `chat-app-5xx-errors-${DEPLOYMENT_SUFFIX}`,
  alarmDescription: 'The rooms REST API returned 5XX errors in the last 5 minutes',
  metric: api.metricServerError({ period, statistic: 'Sum' }),
  threshold: 1,
  evaluationPeriods: 1,
  comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
  treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
});

const dashboard = new cloudwatch.Dashboard(monitoringStack, 'ChatDashboard', {
  dashboardName: DASHBOARD_NAME,
});
dashboard.addWidgets(
  new cloudwatch.AlarmStatusWidget({ title: 'Alarms', alarms: [serverErrorAlarm], width: 24, height: 3 }),
  new cloudwatch.GraphWidget({
    title: 'GraphQL API (AppSync): messages and subscriptions',
    left: [appSyncMetric('ConnectSuccess'), appSyncMetric('PublishDataMessageSuccess'), appSyncMetric('4XXError')],
    right: [appSyncMetric('Latency', 'Average')],
    width: 12,
  }),
  new cloudwatch.GraphWidget({
    title: 'REST API (API Gateway)',
    left: [api.metricCount({ period }), api.metricClientError({ period }), api.metricServerError({ period })],
    right: [api.metricLatency({ period })],
    width: 12,
  }),
  new cloudwatch.GraphWidget({
    title: 'rooms-api Lambda',
    left: [roomsFn.metricInvocations({ period }), roomsFn.metricErrors({ period })],
    right: [roomsFn.metricDuration({ period })],
    width: 12,
  }),
  new cloudwatch.GraphWidget({
    title: 'post-confirmation Lambda',
    left: [confirmFn.metricInvocations({ period }), confirmFn.metricErrors({ period })],
    width: 12,
  }),
);

backend.addOutput({
  custom: {
    restApiUrl: api.url,
    dashboardName: DASHBOARD_NAME,
    alarmName: serverErrorAlarm.alarmName,
  },
});

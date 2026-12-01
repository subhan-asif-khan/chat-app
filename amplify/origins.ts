/**
 * Values that depend on which Amplify app and branch is being deployed.
 * Amplify Hosting sets AWS_APP_ID and AWS_BRANCH during its builds, so each
 * deployment allows its own URL and gets its own CloudWatch names.
 */
const appId = process.env.AWS_APP_ID;
const branch = (process.env.AWS_BRANCH ?? 'main').replace(/[^a-zA-Z0-9-]/g, '-');

/** Suffix that keeps account-wide names (dashboards, alarms) unique per app and branch. */
export const DEPLOYMENT_SUFFIX = `${appId ?? 'sandbox'}-${branch}`;

/** Browser origins allowed to call the REST API. */
export const ALLOWED_ORIGINS = [
  ...(appId ? [`https://${branch}.${appId}.amplifyapp.com`] : []),
  'http://localhost:5173',
];

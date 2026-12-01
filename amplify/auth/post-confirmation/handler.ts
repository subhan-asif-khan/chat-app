import type { PostConfirmationTriggerHandler } from 'aws-lambda';
import { AdminAddUserToGroupCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';

const client = new CognitoIdentityProviderClient();

// Adds every newly confirmed user to the default "Users" group.
export const handler: PostConfirmationTriggerHandler = async (event) => {
  const groupName = process.env.GROUP_NAME ?? 'Users';
  await client.send(
    new AdminAddUserToGroupCommand({
      GroupName: groupName,
      UserPoolId: event.userPoolId,
      Username: event.userName,
    }),
  );
  console.log(JSON.stringify({ msg: 'user added to group', group: groupName, trigger: event.triggerSource }));
  return event;
};

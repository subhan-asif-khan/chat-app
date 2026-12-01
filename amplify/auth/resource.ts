import { defineAuth } from '@aws-amplify/backend';
import { postConfirmation } from './post-confirmation/resource';

/**
 * Cognito user pool with email sign-in and two groups.
 * New users are added to "Users" by the Post Confirmation trigger.
 */
export const auth = defineAuth({
  loginWith: {
    email: true,
  },
  groups: ['Admins', 'Users'],
  triggers: {
    postConfirmation,
  },
  access: (allow) => [allow.resource(postConfirmation).to(['addUserToGroup'])],
});

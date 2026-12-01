import { a, defineData, type ClientSchema } from '@aws-amplify/backend';

/**
 * Chat data in DynamoDB through AppSync (GraphQL).
 * - Room: created only through the REST API (validated, unique slug); any signed-in user can read.
 * - Message: any signed-in user can read and post; authors delete their own; Admins delete any.
 *   Clients subscribe to onCreate/onDelete filtered by roomSlug for real-time updates.
 */
const schema = a.schema({
  Room: a
    .model({
      slug: a.string().required(),
      name: a.string().required(),
      description: a.string(),
      createdBy: a.string(),
    })
    .identifier(['slug'])
    .authorization((allow) => [allow.authenticated().to(['read']), allow.group('Admins').to(['read', 'delete'])]),

  Message: a
    .model({
      roomSlug: a.string().required(),
      content: a.string().required(),
      senderName: a.string().required(),
      createdAt: a.datetime(),
      // Authors can read their owner field but never reassign it. Field rules also apply to
      // deletes, so Admins need 'delete' here to remove other users' messages.
      owner: a
        .string()
        .authorization((allow) => [
          allow.owner().to(['read', 'delete']),
          allow.authenticated().to(['read']),
          allow.group('Admins').to(['read', 'delete']),
        ]),
    })
    .secondaryIndexes((index) => [index('roomSlug').sortKeys(['createdAt']).queryField('listMessagesByRoom')])
    .authorization((allow) => [
      allow.owner().to(['create', 'read', 'delete']),
      allow.authenticated().to(['read']),
      allow.group('Admins').to(['read', 'delete']),
    ]),
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: 'userPool',
  },
});

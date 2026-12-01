import type { APIGatewayProxyEvent, APIGatewayProxyHandler, APIGatewayProxyResult } from 'aws-lambda';
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';

const db = DynamoDBDocumentClient.from(new DynamoDBClient());
const table = process.env.ROOM_TABLE!;
const messageTable = process.env.MESSAGE_TABLE!;
// GSI that Amplify creates for Message.secondaryIndexes(index('roomSlug').sortKeys(['createdAt'])).
const MESSAGES_BY_ROOM_INDEX = 'messagesByRoomSlugAndCreatedAt';

/** Deletes every message in a room so a re-created room with the same name starts empty. */
async function purgeMessages(slug: string): Promise<number> {
  let deleted = 0;
  let start: Record<string, unknown> | undefined;
  do {
    const page = await db.send(
      new QueryCommand({
        TableName: messageTable,
        IndexName: MESSAGES_BY_ROOM_INDEX,
        KeyConditionExpression: 'roomSlug = :s',
        ExpressionAttributeValues: { ':s': slug },
        ProjectionExpression: 'id',
        ExclusiveStartKey: start,
      }),
    );
    const ids = (page.Items ?? []).map((i) => i.id as string);
    for (let i = 0; i < ids.length; i += 25) {
      let requests: Record<string, unknown[]> | undefined = {
        [messageTable]: ids.slice(i, i + 25).map((id) => ({ DeleteRequest: { Key: { id } } })),
      };
      // Retry anything DynamoDB could not process in this batch.
      for (let attempt = 0; requests && Object.keys(requests).length && attempt < 5; attempt++) {
        const res = await db.send(new BatchWriteCommand({ RequestItems: requests as never }));
        requests = res.UnprocessedItems as Record<string, unknown[]> | undefined;
      }
    }
    deleted += ids.length;
    start = page.LastEvaluatedKey;
  } while (start);
  return deleted;
}
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '').split(',').filter(Boolean);

const NAME_RE = /^[\p{L}\p{N} _-]{2,40}$/u;

function respond(event: APIGatewayProxyEvent, statusCode: number, body: unknown): APIGatewayProxyResult {
  const origin = event.headers?.origin ?? event.headers?.Origin ?? '';
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': allowedOrigins.includes(origin) ? origin : (allowedOrigins[0] ?? ''),
      Vary: 'Origin',
    },
    body: JSON.stringify(body),
  };
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export const handler: APIGatewayProxyHandler = async (event) => {
  // Identity and groups come from the Cognito authorizer, never from the request body.
  const claims = event.requestContext.authorizer?.claims ?? {};
  const sub: string | undefined = claims.sub;
  if (!sub) return respond(event, 401, { message: 'Unauthorized' });
  const groups = String(claims['cognito:groups'] ?? '');
  const isAdmin = groups.split(/[,\s[\]]+/).includes('Admins');

  try {
    if (event.httpMethod === 'POST' && event.resource === '/rooms') {
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(event.body ?? '{}');
      } catch {
        return respond(event, 400, { message: 'Invalid JSON body' });
      }
      const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
      const description = typeof body.description === 'string' ? body.description.trim().slice(0, 120) : '';
      if (!NAME_RE.test(name)) {
        return respond(event, 400, {
          message: 'Room names must be 2-40 characters: letters, numbers, spaces, - or _',
        });
      }
      const slug = slugify(name);
      if (slug.length < 2) return respond(event, 400, { message: 'Room name needs at least 2 letters or numbers' });

      const now = new Date().toISOString();
      const item = {
        slug,
        name,
        description: description || null,
        createdBy: String(claims.email ?? sub),
        createdAt: now,
        updatedAt: now,
        __typename: 'Room',
      };
      try {
        await db.send(
          new PutCommand({ TableName: table, Item: item, ConditionExpression: 'attribute_not_exists(slug)' }),
        );
      } catch (err) {
        if (err instanceof ConditionalCheckFailedException) {
          return respond(event, 409, { message: `A room called "${slug}" already exists` });
        }
        throw err;
      }
      console.log(JSON.stringify({ msg: 'room created', slug, sub }));
      return respond(event, 201, { slug, name, description: item.description });
    }

    if (event.httpMethod === 'DELETE' && event.resource === '/rooms/{slug}') {
      if (!isAdmin) {
        console.warn(JSON.stringify({ msg: 'non-admin room delete refused', sub }));
        return respond(event, 403, { message: 'Only Admins can delete rooms' });
      }
      const slug = event.pathParameters?.slug ?? '';
      // Messages first: if this fails part-way, the room still exists and the delete can be retried.
      const messagesDeleted = await purgeMessages(slug);
      try {
        await db.send(
          new DeleteCommand({ TableName: table, Key: { slug }, ConditionExpression: 'attribute_exists(slug)' }),
        );
      } catch (err) {
        if (err instanceof ConditionalCheckFailedException) return respond(event, 404, { message: 'Room not found' });
        throw err;
      }
      console.log(JSON.stringify({ msg: 'room deleted', slug, messagesDeleted, sub }));
      return respond(event, 200, { deleted: slug, messagesDeleted });
    }

    return respond(event, 404, { message: 'Not found' });
  } catch (err) {
    console.error(JSON.stringify({ msg: 'request failed', error: (err as Error).message }));
    return respond(event, 500, { message: 'Internal error' });
  }
};

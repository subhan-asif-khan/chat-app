import { defineFunction } from '@aws-amplify/backend';
import { ALLOWED_ORIGINS } from '../../origins';

export const roomsApi = defineFunction({
  name: 'rooms-api',
  entry: './handler.ts',
  timeoutSeconds: 10,
  memoryMB: 256,
  // Lives in the data stack: it is granted the Room table, and API Gateway sits in front of it.
  resourceGroupName: 'data',
  environment: {
    ALLOWED_ORIGINS: ALLOWED_ORIGINS.join(','),
  },
});

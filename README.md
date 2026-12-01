# Chat App

A real-time, serverless chat app on AWS, built for the Introduction to Cloud Computing final project (21L-1792, Subhan Asif Khan, FAST-NU Lahore, Fall 2026).

**Live:** https://main.d3ppchngc8n3ga.amplifyapp.com

Signed-in users create and join rooms and see messages appear instantly. Admins can delete any message or room. Everything runs in `ap-southeast-2` on the AWS Free plan.

## Architecture

| Part              | Service                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------ |
| Hosting and CI/CD | AWS Amplify Hosting (Gen 2), connected to this repository, `amplify.yml`                   |
| Sign-in           | Amazon Cognito user pool, groups `Admins` and `Users`                                      |
| Default group     | Post Confirmation Lambda (`amplify/auth/post-confirmation`)                                |
| REST API          | API Gateway + Lambda `rooms-api` (`amplify/functions/rooms-api`), Cognito authorizer       |
| GraphQL API       | AWS AppSync + DynamoDB (`Room`, `Message`), real-time `onCreate`/`onDelete` subscriptions  |
| Monitoring        | CloudWatch dashboard `chat-app-<app>-<branch>`, alarm `chat-app-5xx-errors-<app>-<branch>` |

- `POST /rooms` creates a room with a validated, unique name. `DELETE /rooms/{slug}` is Admin-only.
- Messages are created and deleted through AppSync, so every open client gets them in real time.
- API Gateway, CloudWatch and AppSync logging are custom CDK in `amplify/backend.ts`.

## Run locally

Requires Node.js 22+ and AWS credentials.

```bash
npm install
npx ampx sandbox --once   # deploys a personal backend and writes amplify_outputs.json
npm run dev
```

## Checks

```bash
npm run lint           # oxlint
npm run format:check   # Prettier
npm audit --omit=dev
```

GitHub Actions (`.github/workflows/ci.yml`) also runs Gitleaks and CodeQL on every push and pull request.

## Deploy

Pushes to `main` deploy through Amplify Hosting using `amplify.yml` (backend with `ampx pipeline-deploy`, then the Vite build).

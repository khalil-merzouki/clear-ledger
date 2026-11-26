# Project Guidelines

This project containes the implementation of ClearLedger project, the description and requirements are found in Notion https://app.notion.com/p/ClearLedger-MVP-Product-Requirements-Epics-4212db5d72748172b817df8532ad8c30 please follow the guidelines below so that the development experience

## Tech stack

For the Frontend (clear-ledger-view) we will use Typescript, React, vite, Tailwind CSS, TanStack Router, TanStack Table, Zustand, Zod
For the Backend (clear-ledger-server) we will use typescript, Nestjs, and Docker Compose
Database PostgreSQL, Cache Redis, Backgound jobs BullMQ with Redis, and Reverse proxy Nginx
pnpm, eslint, prettier

## Project Guidelines

- Please stay within the core stack, prefer existing libraries and patterns over adding new frameworks.
- run prettier and eslint after each change
- Use strict types, validate inputs at system boundaries, and keep database changes in explicit migrations.
- Run tests after making changes. The specific tests that will be run should be part of the directory's AGENTS.md file.
- Services must run through the repository's documented pnpm and Docker commands; do not introduce machine-specific setup.

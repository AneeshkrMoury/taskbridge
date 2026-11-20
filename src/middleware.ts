import { defineMiddleware } from 'astro:middleware';
import { handleAdminMiddleware } from './lib/middleware-handler.ts';

export const onRequest = defineMiddleware(handleAdminMiddleware);

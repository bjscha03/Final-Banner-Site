import { defineConfig } from '@playwright/test';
import routes from './playwright.routes.config';

export default defineConfig({ ...routes, testMatch: 'blog-route-recovery.playwright.spec.ts' });

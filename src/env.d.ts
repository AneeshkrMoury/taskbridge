/// <reference path="../.astro/types.d.ts" />
/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    adminUser?: string;
    runtime?: {
      env?: Record<string, any>;
    };
  }
}

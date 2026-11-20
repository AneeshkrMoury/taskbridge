/**
 * TaskBridge — Admin Password Hash Generator
 *
 * Generates PBKDF2-SHA256 password hashes configured for Cloudflare Workers plans:
 * - Free Plan: 25,000 iterations (~6-8ms CPU time, safely within 10ms hard CPU limit)
 * - Paid / Standard Plan: 100,000 iterations
 *
 * Usage:
 *   node scripts/generate-password-hash.mjs [password] [iterations]
 * Or run interactively (prompted) to keep plaintext passwords out of shell history:
 *   node scripts/generate-password-hash.mjs
 */

import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { hashPassword, verifyPassword } from '../src/lib/auth.ts';

const args = process.argv.slice(2);
let password = args[0];
const requestedIterations = args[1] ? parseInt(args[1], 10) : undefined;

console.log('=== TaskBridge Administrator Password Hash Generator ===\n');

if (!password) {
  if (input.isTTY) {
    const rl = readline.createInterface({ input, output });
    try {
      password = await rl.question('Enter administrator password to hash: ');
    } finally {
      rl.close();
    }
  }
}

if (!password || !password.trim()) {
  console.log('Usage:');
  console.log('  node scripts/generate-password-hash.mjs [password] [iterations]');
  console.log('Or run interactively in a terminal without arguments to avoid shell history logging.\n');
  process.exit(1);
}

if (requestedIterations) {
  const hash = await hashPassword(password, undefined, requestedIterations);
  const verified = await verifyPassword(password, hash);
  console.log(`Custom Work Factor (${requestedIterations} iterations):`);
  console.log(`Hash:     ${hash}`);
  console.log(`Verified: ${verified ? 'PASSED' : 'FAILED'}\n`);
} else {
  // Free plan hash (25,000 iterations, <10ms CPU)
  const freePlanHash = await hashPassword(password, undefined, 25000);
  const freeVerified = await verifyPassword(password, freePlanHash);

  // Paid plan hash (100,000 iterations)
  const paidPlanHash = await hashPassword(password, undefined, 100000);
  const paidVerified = await verifyPassword(password, paidPlanHash);

  console.log('Option 1: Cloudflare Workers FREE Plan (Recommended for Free tier):');
  console.log('CPU Limit: 10ms | Iterations: 25,000 | Est. CPU: ~6-8ms');
  console.log(`ADMIN_PASSWORD_HASH="${freePlanHash}"`);
  console.log(`Verification check: ${freeVerified ? 'PASSED' : 'FAILED'}\n`);

  console.log('Option 2: Cloudflare Workers PAID / Standard Plan:');
  console.log('CPU Limit: 50ms+ | Iterations: 100,000 | Est. CPU: ~20-25ms');
  console.log(`ADMIN_PASSWORD_HASH="${paidPlanHash}"`);
  console.log(`Verification check: ${paidVerified ? 'PASSED' : 'FAILED'}\n`);
}

console.log('Set this value in Cloudflare Workers secrets:');
console.log('  npx wrangler secret put ADMIN_PASSWORD_HASH\n');

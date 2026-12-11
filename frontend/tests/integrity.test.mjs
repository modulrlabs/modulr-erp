import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, '../src');

function walkSourceFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

const sourceFiles = walkSourceFiles(srcRoot);

test('no hardcoded bank account numbers, placeholder numbers, or legacy support phone numbers remain in frontend/src', () => {
  const forbiddenPatterns = [
    /1000-XXXX-XXXX/i,
    /\b8001234567\b/,
    /\bMODULR_BANK_DETAILS\b/,
    /\bMODULR_WHATSAPP_INTL\b/,
    /\bMODULR_WHATSAPP_DISPLAY\b/,
    /074\s*208\s*4292/,
    /94742084292/,
  ];

  const violations = [];
  for (const filePath of sourceFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const pattern of forbiddenPatterns) {
      if (pattern.test(content)) {
        violations.push(`${path.relative(srcRoot, filePath)} matched ${pattern}`);
      }
    }
  }

  assert.deepEqual(violations, [], `Found forbidden hardcoded constants:\n${violations.join('\n')}`);
});

test('billing screens fetch /api/billing/bank-details/ and handle unconfigured bank details safely', () => {
  const billingApi = fs.readFileSync(path.join(srcRoot, 'api/billing.ts'), 'utf8');
  assert.match(billingApi, /\/billing\/bank-details\//);

  const registerPage = fs.readFileSync(
    path.join(srcRoot, 'features/auth/RegisterShopPage.tsx'),
    'utf8'
  );
  assert.match(registerPage, /getBankDetails/);
  assert.match(registerPage, /Contact us to complete payment/);

  const upgradePanel = fs.readFileSync(
    path.join(srcRoot, 'features/billing/BillingUpgradePanel.tsx'),
    'utf8'
  );
  assert.match(upgradePanel, /getBankDetails/);
  assert.match(upgradePanel, /Contact us to complete payment/);
});

test('pricing plans and marketing pages do not advertise unbuilt multi-branch or automated SMS/WhatsApp pack features', () => {
  const unbuiltPatterns = [
    /Up to 3 Branches/i,
    /Multi-branch/i,
    /Inter-branch/i,
    /\bExtra Branch\b/i,
    /\bextra_branch\b/,
    /\bwhatsapp_pack\b/,
    /250 automated messages/i,
    /per month \/ branch/i,
  ];

  const violations = [];
  for (const filePath of sourceFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const pattern of unbuiltPatterns) {
      if (pattern.test(content)) {
        violations.push(`${path.relative(srcRoot, filePath)} matched ${pattern}`);
      }
    }
  }

  assert.deepEqual(violations, [], `Found unbuilt marketing/pricing claims:\n${violations.join('\n')}`);

  const pricingTs = fs.readFileSync(path.join(srcRoot, 'lib/pricing.ts'), 'utf8');
  assert.match(pricingTs, /monthlyPrice:\s*1490\b/);
  assert.match(pricingTs, /monthlyPrice:\s*3490\b/);
  assert.match(pricingTs, /monthlyPrice:\s*7990\b/);
});

test('no retired API endpoints or hardcoded page_size: 100 selectors remain in frontend/src', () => {
  const violations = [];
  for (const filePath of sourceFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    if (/\/inventory\/products\/upload-csv\//.test(content)) {
      violations.push(`${path.relative(srcRoot, filePath)} still calls upload-csv`);
    }
    if (/\/sales\/invoices\/\$\{[^}]+\}\/return\//.test(content)) {
      violations.push(`${path.relative(srcRoot, filePath)} still calls legacy invoice return`);
    }
    if (/page_size:\s*100\b/.test(content)) {
      violations.push(`${path.relative(srcRoot, filePath)} still uses page_size: 100`);
    }
  }

  assert.deepEqual(violations, [], `Found retired API or 100-item limit usage:\n${violations.join('\n')}`);
});

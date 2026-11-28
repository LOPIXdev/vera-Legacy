#!/usr/bin/env node
'use strict';

const { runScenarioContracts } = require('./scenario_contract_harness');

async function main() {
  const summary = await runScenarioContracts();
  process.exit(summary.failed_unexpected > 0 || summary.shadow_must_match_failures > 0 ? 1 : 0);
}

if (require.main === module) {
  main().catch(err => {
    console.error('[scenario_contract_runner] ' + (err && (err.stack || err.message) || err));
    process.exit(2);
  });
}

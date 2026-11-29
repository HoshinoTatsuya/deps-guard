#!/usr/bin/env node
'use strict';
/**
 * Dependency supply chain gate. The working directory is the project root
 * (where deps-guard.json lives). Exit code: 0 clean, 1 violations, 2 not
 * verified or an input could not be read.
 */
require('../dist/cli/run.js');

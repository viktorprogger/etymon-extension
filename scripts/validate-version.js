#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const packageJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')
);

const gitTag = process.env.GITHUB_REF_NAME;

if (!gitTag) {
  console.error('GITHUB_REF_NAME environment variable is not set');
  process.exit(1);
}

const expectedVersion = `v${packageJson.version}`;

if (gitTag !== expectedVersion) {
  console.error(
    `Version mismatch: package.json has ${packageJson.version}, but git tag is ${gitTag}`
  );
  process.exit(1);
}

console.log(`Version validated: ${expectedVersion}`);

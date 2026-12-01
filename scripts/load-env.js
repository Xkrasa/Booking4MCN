'use strict';

const path = require('node:path');
const { config } = require('dotenv');

const root = path.resolve(__dirname, '..');
config({ path: path.join(root, '.env'), quiet: true });

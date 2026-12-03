#!/usr/bin/env node
// Credential-less action server. Its tools do not write anything: they forward a proposal to the bot
// over the action socket and return the bot's real answer ("card a1b2c3d4 pending approval" or
// "rejected: reason"), so the model cannot claim an effect that did not happen.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStdio } from './jsonrpc-stdio.js';
import { callSocket, socketFromEnv } from './socket-client.js';

const ANN = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** @param {{forward: (tool: string, args: any) => Promise<{ok: boolean, text: string}>}} o */
export function createActionServer({ forward }) {
  const tool = (name, description, properties, required) => ({
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: ANN,
    handler: async (args) => {
      const r = await forward(name, args);
      return { text: r.text, isError: !r.ok };
    },
  });
  return {
    name: 'demo_actions',
    version: '0.1.0',
    tools: [
      tool('propose_note', 'Propose adding a note to the owner\'s notebook for a date. Creates a card; the owner decides.', {
        text: { type: 'string', maxLength: 1000 },
        date: { type: 'string', maxLength: 10 },
      }, ['text']),
      tool('propose_deadline', 'Propose a new deadline (title, due YYYY-MM-DD, optional group_id). Creates a card; the owner decides.', {
        title: { type: 'string', maxLength: 120 },
        due: { type: 'string', maxLength: 10 },
        group_id: { type: ['string', 'null'], maxLength: 20 },
      }, ['title', 'due']),
      tool('propose_reply_draft', 'Propose saving a reply draft to a contact code. Drafts are never sent.', {
        to_code: { type: 'string', maxLength: 20 },
        body: { type: 'string', maxLength: 2000 },
      }, ['to_code', 'body']),
    ],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { socketPath, token } = socketFromEnv();
  serveStdio(createActionServer({ forward: (tool, args) => callSocket({ socketPath, token, request: { op: 'propose', tool, args } }) }));
}

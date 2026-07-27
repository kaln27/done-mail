import type { MigrationDefinition } from './types';

export const migration: MigrationDefinition = {
  name: 'sent_mail_cc',
  statements: [
    `ALTER TABLE sent_mails ADD COLUMN cc_json TEXT NOT NULL DEFAULT '[]'`
  ]
};

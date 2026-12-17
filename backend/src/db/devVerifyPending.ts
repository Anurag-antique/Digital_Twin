import 'dotenv/config';
import { createDatabase } from './schema.ts';
import { activatePendingOrganizationsForDev } from '../auth/verification.ts';

const db = createDatabase();
try {
  const result = activatePendingOrganizationsForDev(db);
  console.log(`Controlled dev activation complete: ${result.count} pending organization(s) verified.`);
} finally {
  db.close();
}

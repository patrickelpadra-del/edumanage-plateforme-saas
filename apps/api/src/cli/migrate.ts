import { required } from './env.js';
import { migrate } from './migrations.js';

await migrate(required('DATABASE_ADMIN_URL'), required('DATABASE_URL'), console.log);
console.log('Base de données à jour.');

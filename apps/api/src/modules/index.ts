import type { App } from '../core/http.js';
import type { PaymentProvider } from '../payments/provider.js';
import { attendanceModule } from './attendance.js';
import { authModule } from './auth.js';
import { communicationModule } from './communication.js';
import { dashboardModule } from './dashboard.js';
import { financeModule } from './finance.js';
import { gradingModule } from './grading.js';
import { mfaModule } from './mfa.js';
import { notifyModule } from './notify.js';
import { peopleModule } from './people.js';
import { schoolModule } from './school.js';
import { timetableModule } from './timetable.js';

export function registerModules(app: App): { provider: PaymentProvider | null } {
  authModule(app);
  mfaModule(app);
  schoolModule(app);
  timetableModule(app);
  peopleModule(app);
  attendanceModule(app);
  gradingModule(app);
  communicationModule(app);
  notifyModule(app);
  dashboardModule(app);
  return { provider: financeModule(app) };
}

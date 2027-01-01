import { post } from './api';

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const registration = () => navigator.serviceWorker.getRegistration();

export async function pushEnabled(): Promise<boolean> {
  return pushSupported() && Notification.permission === 'granted' && Boolean(await (await registration())?.pushManager.getSubscription());
}

export async function enablePush(key: string): Promise<void> {
  const reg = await registration();
  if (!reg) throw new Error("L'application n'est pas encore prête. Rechargez la page.");
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Autorisez les notifications dans les réglages du navigateur.');
  const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  const { endpoint, keys } = sub.toJSON();
  await post('/push/subscribe', { endpoint, p256dh: keys!.p256dh, auth: keys!.auth });
}

export async function disablePush(): Promise<void> {
  const sub = await (await registration())?.pushManager.getSubscription();
  if (!sub) return;
  await post('/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => undefined);
  await sub.unsubscribe();
}

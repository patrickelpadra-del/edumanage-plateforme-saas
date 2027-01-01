import { createHmac, randomUUID } from 'node:crypto';

const ADMIN = '0810000001', KALALA = '0810000002', NSIMBA = '0810000003', KABEYA = '0810000010', SARAH = 'elv-0001';
const PHONE = { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true };
const text = (page, t) => page.getByText(t, { exact: false }).first();
const button = (page, name) => page.getByRole('button', { name, exact: true });
const row = (page, name) => page.locator('tr', { hasText: name });
const toast = (page, t) => page.locator('.toast', { hasText: t }).first().waitFor();
const digits = async (locator) => Number((await locator.innerText()).replace(/\D/g, ''));
/** Partie en francs ou en dollars d'un solde comme « 150 000 FC + 25,00 $ ». */
const part = (s, symbol) => Number((s.replace(/[\s\u00a0]/g, '').split('+').find((p) => p.endsWith(symbol)) ?? '0').replace(',', '.').replace(/[^\d.]/g, ''));
const due = async (page, symbol) => part(await page.locator('.page-heading b').innerText(), symbol);

/** Code affiché par l'application d'authentification, calculé ici comme le ferait un téléphone. */
function authenticator(secret, shift = 0) {
  const bits = [...secret.replace(/\s/g, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + shift));
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export const groups = {
  async 'double authentification et effacement'({ open, check, BASE, shot }) {
    const PASSWORD = 'Fleuve-Large-2026';
    const page = await open(PHONE);
    page.on('dialog', (d) => void d.accept());
    await page.goto(`${BASE}/inscription`);
    await page.fill('[name=school]', 'Collège Double Clé'); await page.fill('[name=name]', 'Agnès Mputu'); await page.fill('[name=phone]', '0970000101'); await page.fill('[name=password]', PASSWORD); await page.check('[name=terms]');
    await button(page, 'Créer mon établissement').click(); await button(page, 'Configurer mon école').click();
    await page.getByRole('link', { name: 'Activer la double authentification' }).click();
    await button(page, 'Activer').first().click();
    await page.fill('dialog [name=password]', 'mauvais'); await button(page, 'Continuer').click(); await text(page, 'Le mot de passe est incorrect').waitFor();
    check('l’activation demande le mot de passe', true);
    await page.fill('dialog [name=password]', PASSWORD); await button(page, 'Continuer').click();
    await page.locator('svg.qr path').waitFor();
    const secret = await page.locator('.secret').innerText();
    check('QR code et clé affichés', /^[A-Z2-7 ]{39}$/.test(secret) && await page.locator('dialog a[href^="otpauth://totp/"]').count() === 1);
    await shot(page, 'mfa-qr');
    await page.fill('dialog [name=code]', authenticator(secret)); await button(page, 'Vérifier et activer').click();
    await page.locator('.codes li').first().waitFor();
    const codes = await page.locator('.codes li').allInnerTexts();
    check('huit codes de secours remis', codes.length === 8);
    await shot(page, 'mfa-codes');
    await button(page, 'J’ai noté mes codes').click(); await page.locator('.pill', { hasText: 'Active' }).waitFor();
    await page.goto(BASE); await text(page, 'Mettre votre école en route').waitFor();
    check('le rappel disparaît une fois la protection active', await page.getByText('Activer la double authentification').count() === 0);

    await page.goto(`${BASE}/compte`); await button(page, 'Se déconnecter de cet appareil').click();
    const signIn = async () => { await page.fill('[name=identifier]', '0970000101'); await page.fill('[name=password]', PASSWORD); await button(page, 'Se connecter').click(); await page.locator('[name=code]').waitFor(); };
    await signIn();
    await page.fill('[name=code]', '000000'); await button(page, 'Vérifier').click(); await text(page, 'Code incorrect').waitFor();
    check('le mot de passe seul ne suffit plus', (await page.request.get(`${BASE}/api/auth/me`)).status() === 401);
    await page.fill('[name=code]', authenticator(secret, 1)); await button(page, 'Vérifier').click(); await text(page, 'Mettre votre école en route').waitFor();
    check('connexion avec le code du téléphone', true);
    await page.goto(`${BASE}/compte`); await button(page, 'Se déconnecter de cet appareil').click();
    await signIn(); await page.fill('[name=code]', codes[0]); await button(page, 'Vérifier').click(); await text(page, 'Mettre votre école en route').waitFor();
    await page.goto(`${BASE}/compte`); await text(page, 'Il vous reste 7 codes de secours').waitFor();
    check('connexion avec un code de secours, décompté', true);

    // Un enseignant perd son téléphone, puis quitte l'école.
    await page.goto(`${BASE}/enseignants`); await button(page, 'Ajouter').first().click(); await page.fill('dialog [name=name]', 'Denis Lukusa'); await page.fill('dialog [name=phone]', '0970000102'); await button(page, 'Enregistrer').click();
    const link = await page.locator('dialog input.copy').inputValue();
    await page.locator('dialog').getByRole('button', { name: 'Fermer', exact: true }).last().click();
    const teacher = await open(); await teacher.goto(link);
    await teacher.fill('[name=password]', 'Craie-Blanche-77'); await teacher.fill('[name=confirm]', 'Craie-Blanche-77'); await teacher.check('[name=terms]'); await button(teacher, 'Activer mon compte').click(); await teacher.waitForSelector('.page-heading');
    await teacher.goto(`${BASE}/compte`); await button(teacher, 'Activer').first().click(); await teacher.fill('dialog [name=password]', 'Craie-Blanche-77'); await button(teacher, 'Continuer').click();
    await teacher.fill('dialog [name=code]', authenticator(await teacher.locator('.secret').innerText())); await button(teacher, 'Vérifier et activer').click(); await button(teacher, 'J’ai noté mes codes').click();
    await page.reload(); await button(row(page, 'Denis Lukusa'), 'Téléphone perdu').click();
    await page.fill('dialog [name=password]', PASSWORD); await button(page, 'Retirer').click(); await toast(page, 'Double authentification retirée');
    await teacher.goto(BASE); await teacher.locator('[name=school]').waitFor();
    check('la direction dépanne l’enseignant, dont les sessions sont fermées', true);
    await button(row(page, 'Denis Lukusa'), 'Désactiver').click(); await toast(page, 'Compte désactivé');
    await button(row(page, 'Denis Lukusa'), 'Anonymiser').click();
    await page.fill('dialog [name=confirm]', 'Denis'); await page.locator('dialog button[type=submit]').click(); await text(page, 'Le nom saisi ne correspond pas').waitFor();
    await page.fill('dialog [name=confirm]', 'Denis Lukusa'); await page.locator('dialog button[type=submit]').click(); await toast(page, 'Compte anonymisé');
    await row(page, 'Denis Lukusa').waitFor({ state: 'detached' });
    await page.goto(`${BASE}/journal`); await page.waitForSelector('tbody tr');
    const journal = await page.locator('tbody').innerText();
    check('compte effacé, son nom ne figure plus dans le journal', journal.includes('Anonymisation d’un compte') && journal.includes('Connexion avec un code de secours') && !journal.includes('Lukusa'));
    check('aucun débordement sur petit écran', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  },

  async 'eleves et familles'({ login, open, check, BASE }) {
    const page = await login(ADMIN);
    let attack = false;
    page.on('dialog', (d) => { if (d.type() === 'alert') attack = true; void d.accept(); });
    await page.goto(`${BASE}/eleves`);
    await button(page, 'Ajouter un élève').click();
    const evil = '<img src=x onerror=alert(1)>';
    await page.fill('[name=last]', evil); await page.fill('[name=first]', 'Aline'); await page.fill('[name=birth]', '2015-03-04');
    await page.selectOption('[name=classId]', { label: '6e primaire' });
    await button(page, 'Enregistrer').click(); await toast(page, 'Dossier créé');
    await page.fill('input[type=search]', 'Aline');
    await row(page, 'Aline').getByRole('link').click();
    await page.waitForSelector('h1');
    check('un nom contenant du code est affiché tel quel, sans être exécuté', !attack && (await page.locator('h1').innerText()).includes('<img') && await page.locator('h1 img').count() === 0);
    await button(page, 'Modifier').click(); await page.fill('[name=last]', 'Mbala'); await button(page, 'Enregistrer').click();
    await page.locator('h1', { hasText: 'Aline Mbala' }).waitFor();
    check('dossier modifié', true);

    await button(page, 'Ajouter').click();
    await page.fill('dialog [name=name]', 'Chantal Mbala'); await page.fill('dialog [name=phone]', '0899000111'); await page.check('dialog [name=checked]');
    await page.locator('dialog button[type=submit]').click(); await toast(page, 'Responsable ajouté');
    await button(page, 'Lien d’accès').click();
    const link = await page.locator('dialog input.copy').inputValue();
    check('lien d’accès sans secret dans l’adresse envoyée au serveur', new URL(link).hash.length > 20 && new URL(link).search === '');
    const parent = await open(PHONE);
    await parent.goto(link);
    await parent.fill('[name=password]', 'trois mots 7 simples'); await parent.fill('[name=confirm]', 'trois mots 7 simples'); await parent.check('[name=terms]');
    await button(parent, 'Activer mon compte').click();
    await text(parent, 'Aline Mbala').waitFor();
    check('le parent active son compte et voit son enfant', true);
    const again = await open(); await again.goto(link); await again.locator('.alert.bad').waitFor();
    check('le lien ne fonctionne qu’une fois', true);

    await page.locator('dialog').getByRole('button', { name: 'Fermer', exact: true }).last().click();
    await button(page, 'Retirer').click(); await toast(page, 'Accès retiré');
    await parent.goto(BASE); await text(parent, 'Aucun enfant rattaché').waitFor();
    check('le retrait du lien coupe l’accès immédiatement', true);
    await button(page, 'Archiver').click(); await text(page, 'Dossier archivé.').waitFor();
    check('dossier archivé', true);
    await page.goto(`${BASE}/familles`); await text(page, 'Rattachements à vérifier').waitFor();
    await button(page, 'Refuser').click(); await toast(page, 'Demande refusée');
    check('demande de rattachement refusée', true);
  },

  async 'appel hors connexion et conflit'({ login, check, BASE }) {
    const page = await login(NSIMBA, { ...PHONE, serviceWorkers: 'allow' });
    await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => Boolean(navigator.serviceWorker.controller)));
    await page.getByRole('link', { name: /2e secondaire/ }).first().click();
    await page.waitForSelector('.roll li');
    const url = page.url();
    const net = page.context();
    await net.setOffline(true);
    await button(page, 'Marquer les autres présents').click();
    await page.locator('.roll li').first().locator('input.absent').check();
    await page.locator('.roll li').first().getByPlaceholder('Motif').fill('Malade');
    await button(page, 'Enregistrer l’appel').click(); await toast(page, 'gardé sur ce téléphone');
    check('appel saisi sans réseau', true);
    await page.goto(url); await page.waitForSelector('.roll li');
    check('après fermeture, sans réseau, la saisie est retrouvée', await page.locator('.roll li').first().locator('input.absent').isChecked() && await page.locator('.roll li').first().getByPlaceholder('Motif').inputValue() === 'Malade');

    // Pendant ce temps, la direction fait le même appel.
    const admin = await login(ADMIN);
    await admin.goto(url); await button(admin, 'Marquer les autres présents').click(); await button(admin, 'Enregistrer l’appel').click(); await toast(admin, 'Appel enregistré');

    await net.setOffline(false);
    await page.goto(`${BASE}/presences`);
    await page.locator('.pill', { hasText: 'Conflit' }).waitFor();
    check('conflit signalé, rien n’est écrasé', (await page.locator('.notice table tbody tr').count()) === 1);
    await admin.reload(); await admin.waitForSelector('.roll li');
    check('la version de la direction est intacte', await admin.locator('.roll li').first().locator('input.present').isChecked());
    await button(page, 'Garder ma version').click(); await toast(page, 'Votre version a été enregistrée');
    await admin.reload(); await admin.waitForSelector('.roll li');
    check('version choisie enregistrée', await admin.locator('.roll li').first().locator('input.absent').isChecked());

    // Une seconde modification sans concurrence part toute seule au retour du réseau.
    await page.goto(url); await page.waitForSelector('.roll li');
    await net.setOffline(true);
    await page.locator('.roll li').nth(1).locator('input.late').check(); await button(page, 'Enregistrer l’appel').click(); await toast(page, 'gardé sur ce téléphone');
    await net.setOffline(false); await toast(page, '1 appel envoyé');
    check('envoi automatique au retour du réseau', true);
  },

  async 'notes et bulletins'({ login, check, BASE, shot }) {
    const teacher = await login(KALALA);
    teacher.on('dialog', (d) => void d.accept());
    await teacher.goto(`${BASE}/notes`);
    await row(teacher, '4e secondaire').getByRole('link').first().click();
    await button(teacher, 'Nouvelle évaluation').click();
    await teacher.fill('[name=title]', 'Interrogation surprise'); await teacher.fill('[name=max]', '20'); await teacher.locator('dialog button[type=submit]').click();
    await teacher.waitForSelector('.roll li');
    const sarah = teacher.locator('.roll li', { hasText: 'Sarah' });
    await sarah.locator('.score').fill('25');
    check('note au-dessus du maximum refusée', await button(teacher, 'Enregistrer les notes').isDisabled());
    await sarah.locator('.score').fill('17,5'); await button(teacher, 'Enregistrer les notes').click(); await toast(teacher, 'Notes enregistrées');

    const parent = await login(KABEYA, PHONE);
    await parent.getByRole('link', { name: 'Résultats et bulletins' }).click(); await parent.waitForSelector('.panel table');
    check('brouillon invisible pour la famille', await parent.getByText('Interrogation surprise').count() === 0);
    await button(teacher, 'Publier aux familles').click(); await toast(teacher, 'Publié');
    await parent.reload(); await text(parent, 'Interrogation surprise').waitFor();
    check('note publiée visible', (await row(parent, 'Interrogation surprise').innerText()).includes('17,5/20'));
    await parent.getByRole('button', { name: /Notifications/ }).click(); await parent.locator('.popover .notice').first().waitFor();
    check('famille prévenue dans l’application', (await parent.locator('.popover').innerText()).includes('Mathématiques'));

    const admin = await login(ADMIN);
    admin.on('dialog', (d) => void d.accept());
    await admin.goto(`${BASE}/notes`); await admin.getByRole('link', { name: '4e secondaire', exact: true }).click();
    await admin.waitForSelector('.panel tbody tr'); await button(admin, 'Publier les bulletins').click(); await toast(admin, 'bulletins publiés');
    await parent.reload(); await parent.getByRole('link', { name: /Bulletin du/ }).click(); await parent.waitForSelector('.sheet');
    check('bulletin lisible par le parent', /Mathématiques/.test(await parent.locator('.sheet').innerText()) && /sur 9/.test(await parent.locator('.sheet').innerText()));
    await shot(parent, 'bulletin-mobile');
    const pupil = await login(SARAH);
    await pupil.getByRole('link', { name: 'Résultats et bulletins' }).click(); await pupil.getByRole('link', { name: /Bulletin du/ }).click(); await pupil.waitForSelector('.sheet');
    await shot(pupil, 'bulletin');
    check('bulletin lisible par l’élève, sans information financière', !/FC/.test(await pupil.locator('body').innerText()));
    await teacher.reload(); await text(teacher, 'les notes sont verrouillées').waitFor();
    check('notes verrouillées après publication du bulletin', await teacher.locator('.score').first().isDisabled());
  },

  async 'caisse et recus'({ login, check, BASE, shot }) {
    const page = await login(ADMIN);
    await page.goto(`${BASE}/finances`);
    await page.selectOption('[aria-label="Filtrer les comptes"]', 'false'); await page.fill('input[type=search]', 'Kanku');
    await row(page, 'Nathan').getByRole('link').first().click(); await page.waitForSelector('.page-heading b');
    const before = await due(page, 'FC');
    await button(page, 'Enregistrer un paiement').click(); await page.selectOption('[name=fees]', 'CDF'); await page.fill('[name=amount]', '50 000'); await button(page, 'Enregistrer le paiement').dblclick();
    await page.getByRole('link', { name: 'Voir et imprimer le reçu' }).click(); await page.waitForSelector('.sheet');
    const receipt = await page.locator('.sheet').innerText();
    check('reçu numéroté avec le montant et le solde', /REC-\d{4}-\d{6}/.test(receipt) && /50\s000\sFC/.test(receipt) && !/SIMULATION/.test(receipt));
    await shot(page, 'recu');
    await page.goBack(); await page.waitForSelector('.page-heading b');
    check('un double clic ne crée qu’un paiement', await due(page, 'FC') === before - 50_000);
    await row(page, receipt.match(/REC-\d{4}-\d{6}/)[0]).getByRole('button', { name: 'Annuler' }).click();
    await page.fill('[name=reason]', 'Erreur de saisie'); await button(page, 'Annuler ce paiement').click(); await toast(page, 'Paiement annulé');
    for (let i = 0; i < 50 && await due(page, 'FC') !== before; i++) await page.waitForTimeout(100);
    check('annulation motivée, solde rétabli, trace conservée', await due(page, 'FC') === before && await page.locator('.pill', { hasText: 'Annulé' }).count() === 1);
    await page.locator('tr', { hasText: '2e trimestre' }).getByRole('button', { name: 'Remise' }).click();
    await page.fill('[name=amount]', '30000'); await page.fill('[name=reason]', 'Fratrie'); await page.locator('dialog button[type=submit]').click(); await toast(page, 'Remise enregistrée');
    check('remise appliquée', true);
    await page.goto(`${BASE}/finances`); await button(page, 'Frais').click(); await button(page, 'Nouveaux frais').click();
    await page.fill('[name=label]', 'Sortie pédagogique'); await page.fill('[name=amount]', '15000'); await page.fill('[name=due]', '2027-03-01'); await page.selectOption('[name=scope]', { label: '3e secondaire' });
    await button(page, 'Créer et facturer').click(); await toast(page, '9 élèves facturés');
    check('frais facturés à une classe', true);
    await button(page, 'Paiements').click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Exporter' }).click()]);
    check('export comptable', download.suggestedFilename().endsWith('.csv'));
  },

  async 'frais en dollars'({ login, check, BASE, shot }) {
    const page = await login(ADMIN);
    await page.goto(`${BASE}/finances`); await page.locator('.panel.rate').waitFor();
    check('totaux en francs et en dollars séparés', await page.locator('.stats').count() === 2 && await text(page, 'Encaissé en dollars').isVisible());
    await button(page, 'Mettre à jour le taux').click();
    await page.fill('dialog [name=rate]', '8250'); await button(page, 'Appliquer ce taux').click(); await text(page, 'plus de 20 %').waitFor();
    check('un taux inhabituel doit être confirmé', await page.locator('dialog [name=sure]').count() === 1);
    await shot(page, 'taux-inhabituel');
    await page.fill('dialog [name=rate]', '2850'); await page.locator('dialog [name=sure]').waitFor({ state: 'detached' });
    await button(page, 'Appliquer ce taux').click(); await toast(page, 'Taux enregistré');
    check('taux affiché avec sa date et son auteur', /1\s\$\s=\s2\s850\sFC.*Patrick Kabongo/s.test(await page.locator('.panel.rate').innerText()));
    await shot(page, 'finances-deux-monnaies');

    await button(page, 'Frais').click(); await button(page, 'Nouveaux frais').click();
    await page.fill('[name=label]', 'Atelier de robotique'); await page.selectOption('dialog [name=currency]', 'CDF'); await page.fill('dialog [name=amount]', '12,50');
    await page.fill('[name=due]', '2027-04-01'); await page.selectOption('[name=scope]', { label: '4e secondaire' }); await button(page, 'Créer et facturer').click();
    check('pas de centimes en francs', await page.locator('dialog').count() === 1);
    await page.selectOption('dialog [name=currency]', 'USD'); await button(page, 'Créer et facturer').click(); await toast(page, 'élèves facturés');
    check('frais créés en dollars', /12,50\s\$/.test(await row(page, 'Atelier de robotique').innerText()));

    // Le parent voit les deux soldes et règle en francs des frais en dollars.
    const phone = await login(KABEYA, PHONE);
    await phone.getByRole('button', { name: /Sarah/ }).click();
    await phone.getByRole('link', { name: /Solde à régler/ }).click();
    await phone.locator('.panel h2', { hasText: '$' }).first().waitFor();
    check('la famille voit ses deux soldes et l’équivalent au taux de l’école', /150\s000\sFC \+ 22,50\s\$/.test(await phone.locator('.panel h2').first().innerText()) && /214\s125\sFC au taux de l’école/.test(await phone.locator('.panel').first().innerText()));
    await shot(phone, 'famille-deux-soldes');
    await button(phone, 'Payer').click(); await phone.selectOption('dialog [name=fees]', 'USD'); await phone.selectOption('dialog [name=currency]', 'CDF');
    check('le montant exact est proposé dans l’autre monnaie', await phone.inputValue('dialog [name=amount]') === '64125');
    await phone.fill('dialog [name=amount]', '28500');
    check('équivalent affiché avant de payer', /28\s500\sFC = 10,00\s\$/.test(await phone.locator('dialog .alert.info').innerText()));
    await shot(phone, 'payer-en-francs-mobile');
    await phone.fill('dialog [name=phone]', '0812345678'); await button(phone, 'Demander le paiement').click();
    await phone.locator('dialog .alert.good').waitFor({ timeout: 20_000 });
    await phone.getByRole('link', { name: 'Voir le reçu' }).click(); await phone.waitForSelector('.sheet');
    const receipt = await phone.locator('.sheet').innerText();
    check('le reçu montre le montant remis, le taux et le montant porté au compte', /28\s500\sFC/.test(receipt) && /10,00\s\$/.test(receipt) && /1\s\$\s=\s2\s850\sFC/.test(receipt));
    await shot(phone, 'recu-converti-mobile');

    // À la caisse : le taux change pendant que le formulaire est ouvert.
    await page.goto(`${BASE}/finances`); await page.selectOption('[aria-label="Filtrer les comptes"]', 'false'); await page.fill('input[type=search]', 'Sarah Kabeya'); await row(page, 'Sarah').getByRole('link').first().click(); await page.waitForSelector('.page-heading b');
    check('le solde en dollars a baissé, celui en francs non', await due(page, '$') === 12.5 && await due(page, 'FC') === 150_000);
    await button(page, 'Enregistrer un paiement').click(); await page.selectOption('[name=fees]', 'USD'); await page.selectOption('dialog [name=currency]', 'CDF');
    await shot(page, 'caisse-conversion');
    const status = await page.evaluate(() => fetch('/api/finance/rates', { method: 'POST', headers: { 'x-edumanage': '1', 'content-type': 'application/json' }, body: JSON.stringify({ rate: 2900 }) }).then((r) => r.status));
    await button(page, 'Enregistrer le paiement').click(); await text(page, 'Le taux de l\'école a changé').waitFor();
    check('un taux périmé bloque l’enregistrement', status === 200);
    await page.locator('dialog .alert.info', { hasText: /2\s900\sFC/ }).waitFor();
    await page.fill('dialog [name=amount]', '36 500'); await button(page, 'Enregistrer le paiement').click();
    await page.getByRole('link', { name: 'Voir et imprimer le reçu' }).click(); await page.waitForSelector('.sheet');
    check('l’arrondi à la caisse devient une avance', /Avance sur les prochains frais\s+0,09\s\$/.test(await page.locator('.sheet').innerText()));
    await shot(page, 'recu-converti');
    await phone.reload(); await phone.waitForSelector('.sheet');
    check('un ancien reçu garde son taux', /1\s\$\s=\s2\s850\sFC/.test(await phone.locator('.sheet').innerText()));
    await page.goto(`${BASE}/journal`); await page.waitForSelector('tbody tr');
    check('taux et paiement convertis au journal', /1\s\$\s=\s2 900 FC/.test(await page.locator('tbody').innerText()) && /36 500 FC, soit 12,59 \$/.test(await page.locator('tbody').innerText()));
  },

  async 'mobile money simule'({ login, check, BASE, shot }) {
    const page = await login(KABEYA, PHONE);
    await page.getByRole('button', { name: /Josué/ }).click();
    await page.getByRole('link', { name: /Solde à régler|Voir les frais/ }).click();
    const pay = async (number) => { await button(page, 'Payer').click(); await page.fill('dialog [name=phone]', number); await page.fill('dialog [name=amount]', '20000'); await button(page, 'Demander le paiement').click(); };
    const before = await digits(page.locator('.panel h2').first());
    await pay('0812345600');
    check('mention de simulation visible', await page.locator('dialog', { hasText: 'Aucun argent réel ne circule' }).count() === 1);
    await page.locator('dialog .alert.info').waitFor();
    check('jamais « payé » avant la réponse du prestataire', await page.locator('dialog .alert.good').count() === 0);
    await page.locator('dialog .alert.bad').waitFor({ timeout: 20_000 });
    await page.locator('dialog .form-actions').getByRole('button', { name: 'Fermer' }).click();
    check('un refus ne change pas le solde', await digits(page.locator('.panel h2').first()) === before);
    await pay('0812345678');
    await page.locator('dialog .alert.good').waitFor({ timeout: 20_000 });
    await page.getByRole('link', { name: 'Voir le reçu' }).click(); await page.waitForSelector('.sheet');
    check('reçu marqué « simulation »', /SIMULATION/.test(await page.locator('.sheet').innerText()));
    await shot(page, 'recu-simulation-mobile');
    await page.goto(BASE);
    const teacher = await login(KALALA); await teacher.goto(`${BASE}/finances`); await text(teacher, 'Page introuvable').waitFor();
    check('un enseignant n’a pas accès aux finances', true);
  },

  async 'changement d’espace'({ login, check, BASE }) {
    const page = await login(KALALA, PHONE);
    for (const path of ['/presences', '/notes', '/compte']) { await page.goto(BASE + path); await page.waitForSelector('.page-heading'); check(`sélecteur présent sur ${path}`, await page.locator('.role-switch select').isVisible()); }
    await page.locator('.role-switch select').selectOption({ label: 'Parent' }); await text(page, 'Espace famille').waitFor(); await text(page, 'Joël').waitFor();
    check('espace parent ouvert, limité à ses enfants', await page.locator('.child').count() === 1);
    await page.reload(); await text(page, 'Espace famille').waitFor();
    await page.locator('.role-switch select').selectOption({ label: 'Enseignant' }); await text(page, 'Appel du jour').waitFor();
    check('retour à l’espace enseignant', true);
  },

  async 'inscription et mise en route d’une ecole'({ open, check, BASE }) {
    const page = await open();
    await page.goto(`${BASE}/inscription`);
    await page.fill('[name=school]', 'École Les Palmiers'); await page.fill('[name=name]', 'Rose Ngoy'); await page.fill('[name=phone]', '0970000001'); await page.fill('[name=password]', 'court'); await page.check('[name=terms]');
    await button(page, 'Créer mon établissement').click();
    check('mot de passe trop court refusé', await page.locator('[name=password]').evaluate((e) => !e.checkValidity()));
    await page.fill('[name=password]', 'Palmier-Vert-2026'); await button(page, 'Créer mon établissement').click();
    await button(page, 'Configurer mon école').click(); await text(page, 'Mettre votre école en route').waitFor();
    check('nouvelle école vide, en période d’essai', await text(page, 'Période d’essai').isVisible());
    await page.goto(`${BASE}/parametres`); await button(page, 'Nouvelle année').click(); await button(page, 'Créer et activer').click(); await toast(page, 'Année créée');
    await page.locator('form', { hasText: 'Nouvelle matière' }).locator('[name=name]').fill('Lingala'); await button(page, 'Ajouter la matière').click(); await page.locator('.pill', { hasText: 'Lingala' }).waitFor();
    await page.goto(`${BASE}/enseignants`); await button(page, 'Ajouter').first().click(); await page.fill('dialog [name=name]', 'Marc Ilunga'); await page.fill('dialog [name=phone]', '0970000002'); await button(page, 'Enregistrer').click();
    const link = await page.locator('dialog input.copy').inputValue();
    await page.goto(`${BASE}/classes`); await button(page, 'Ajouter une classe').click(); await page.locator('[name=head] option', { hasText: 'Marc Ilunga' }).waitFor({ state: 'attached' });
    await page.fill('[name=name]', '1re primaire'); await page.selectOption('[name=head]', { label: 'Marc Ilunga' }); await button(page, 'Enregistrer').click();
    await page.getByRole('link', { name: '1re primaire' }).click(); await button(page, 'Ajouter').click(); await page.selectOption('[name=subject]', { label: 'Lingala' }); await page.selectOption('[name=teacher]', { label: 'Marc Ilunga' }); await button(page, 'Enregistrer').click(); await page.locator('.notice', { hasText: 'Lingala' }).waitFor();
    check('année, matière, enseignant, classe et cours créés', true);
    const teacher = await open(PHONE); await teacher.goto(link);
    await teacher.fill('[name=password]', 'Craie-Blanche-77'); await teacher.fill('[name=confirm]', 'Craie-Blanche-77'); await teacher.check('[name=terms]'); await button(teacher, 'Activer mon compte').click();
    await text(teacher, '1re primaire').waitFor();
    check('l’enseignant activé trouve sa classe', true);
    await page.goto(`${BASE}/journal`); await page.waitForSelector('tbody tr');
    check('opérations inscrites au journal', (await page.locator('tbody').innerText()).includes('Création d’un compte'));
  },

  async 'isolation, import et messages'({ login, check, BASE }) {
    const horizon = await login(ADMIN);
    await horizon.goto(`${BASE}/eleves`); await horizon.locator('tbody a').first().click(); await horizon.waitForSelector('h1');
    const stolen = horizon.url();
    const page = await login('0820000001', {}, 'cs-lumiere');
    await page.goto(stolen); await text(page, 'Impossible d’afficher cette page').waitFor();
    check('le dossier d’une autre école est introuvable, même avec son adresse exacte', true);
    await page.goto(`${BASE}/eleves`); await text(page, 'Aucun élève trouvé').waitFor();
    check('aucun élève d’une autre école dans la liste', true);

    await page.goto(`${BASE}/parametres`); await button(page, 'Nouvelle année').click(); await button(page, 'Créer et activer').click(); await toast(page, 'Année créée');
    await page.goto(`${BASE}/classes`); await button(page, 'Ajouter une classe').click(); await page.fill('[name=name]', '1re A'); await button(page, 'Enregistrer').click(); await page.getByRole('link', { name: '1re A' }).waitFor();
    await page.goto(`${BASE}/eleves`); await button(page, 'Importer').click();
    const upload = async (csv, encoding = 'latin1') => { await page.setInputFiles('dialog input[type=file]', { name: 'eleves.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, encoding) }); await button(page, 'Vérifier le fichier').click(); };
    const head = 'nom;prenom;classe;parent_nom;parent_telephone;parent_lien\n';
    await upload(`${head}Lukusa;Zoé;Classe inconnue;;;\n`); await text(page, 'Rien n’a été importé').waitFor();
    check('import : erreurs signalées ligne par ligne', (await page.locator('dialog .alert.bad').innerText()).includes('Ligne 2'));
    await upload(`${head}Lukusa;Zoé;1re A;Hélène Lukusa;0820000555;mere\nMayele;Noé;1re A;;;\n`); await page.locator('dialog .alert.good').waitFor();
    await button(page, 'Importer').last().click(); await toast(page, '2 élèves importés'); await text(page, 'Zoé Lukusa').waitFor();
    check('import réussi, accents d’Excel compris', true);

    const parent = await login(KABEYA, PHONE);
    await parent.goto(`${BASE}/communication`); await button(parent, 'Messages').click(); await parent.getByRole('link', { name: /Attestation/ }).waitFor();
    await button(parent, 'Nouveau message').click(); await parent.waitForSelector('dialog [name=subject]');
    check('un parent ne voit que la direction et les enseignants de ses enfants', !(await parent.locator('dialog [name=to]').innerText()).includes('Mbuyi'));
    const subject = `Question ${randomUUID().slice(0, 6)}`;
    await parent.fill('dialog [name=subject]', subject); await parent.fill('dialog [name=body]', 'Bonjour, à quelle heure finit le cours ?'); await button(parent, 'Envoyer').click(); await parent.waitForSelector('.bubble.mine');
    await horizon.goto(`${BASE}/communication`); await horizon.getByRole('link', { name: new RegExp(subject) }).click(); await horizon.waitForSelector('.bubble');
    await horizon.fill('[name=body]', 'À 12h30.'); await button(horizon, 'Répondre').click(); await horizon.waitForSelector('.bubble.mine');
    await parent.reload(); await text(parent, 'À 12h30.').waitFor();
    check('échange parent‑direction', true);
    await horizon.goto(`${BASE}/communication`); await button(horizon, 'Annonce').click(); await horizon.fill('[name=title]', 'Journée portes ouvertes'); await horizon.fill('dialog [name=body]', 'Samedi matin.'); await button(horizon, 'Publier').click(); await toast(horizon, 'Annonce publiée');
    await parent.goto(BASE); await text(parent, 'Journée portes ouvertes').waitFor();
    check('annonce reçue par les parents', true);
  },

  async 'emploi du temps'({ login, check, BASE, shot }) {
    const [page, teacher, pupil, parent] = await Promise.all([login(ADMIN), login(NSIMBA), login(SARAH, PHONE), login(KABEYA, { ...PHONE, serviceWorkers: 'allow' })]);
    page.on('dialog', (d) => void d.accept());
    const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const cell = (day, hour, p = page) => p.locator('.week').getByRole('button', { name: new RegExp(`, ${day} à ${hour}( :|$)`) });
    const bell = async (p, title) => { await p.reload(); await p.getByRole('button', { name: /^Notifications/ }).click(); await p.locator('.popover').getByText(title, { exact: true }).first().waitFor(); };

    // Les heures d'un cycle, puis la semaine d'une classe encore en brouillon.
    await page.goto(`${BASE}/emploi-du-temps`); await page.getByRole('button', { name: /^Modifier les heures · Secondaire/ }).click();
    const lines = await page.locator('.hours-list li').count();
    await button(page, 'Ajouter une heure').click(); await button(page, 'Enregistrer les heures').click(); await toast(page, 'Heures enregistrées');
    await text(page, 'De 7h30 à 12h50').waitFor();
    await page.getByRole('button', { name: /^Modifier les heures · Secondaire/ }).click();
    check('une heure ajoutée à la suite, avec la même durée', await page.locator('.hours-list li').count() === lines + 1 && await page.locator('.hours-list input').last().inputValue() === '12:50');
    await page.getByRole('button', { name: 'Supprimer, ligne 1', exact: true }).click(); await button(page, 'Enregistrer les heures').click(); await text(page, 'Des cours sont placés à 7h30').waitFor();
    check('une heure occupée ne peut pas être supprimée', true);
    await page.locator('dialog').getByRole('button', { name: 'Annuler', exact: true }).click();

    await page.getByRole('link', { name: '2e secondaire', exact: true }).click(); await page.waitForSelector('.week');
    const draft = new URL(page.url()).pathname;
    await teacher.goto(BASE + draft); await text(teacher, 'Pas encore publié').waitFor();
    check('un enseignant ne voit pas un brouillon', await teacher.locator('.lesson').count() === 0);
    await cell('lundi', '10h20').click();
    const taken = page.locator('dialog option', { hasText: 'Français' });
    check('un enseignant déjà pris est signalé et ne peut pas être choisi', (await taken.innerText()).includes('pris en 4e secondaire') && await taken.isDisabled());
    await page.locator('dialog').getByRole('button', { name: 'Annuler', exact: true }).click();
    await cell('jeudi', '11h10').click(); await page.locator('dialog select').selectOption({ label: 'Anglais · Béatrice Nsimba' }); await page.fill('dialog [name=room]', 'Salle 5'); await button(page, 'Enregistrer').click();
    await toast(page, 'Attention : 4e secondaire utilise cette salle');
    await cell('jeudi', '11h10').filter({ hasText: 'Anglais' }).waitFor();
    check('le dernier cours est placé, la salle partagée est signalée', await page.getByText('À placer', { exact: true }).count() === 0);
    await button(page, 'Publier').click(); await toast(page, 'Emploi du temps publié');
    await bell(teacher, 'Emploi du temps disponible');
    await teacher.goto(`${BASE}/emploi-du-temps`); await teacher.locator('.week .lesson', { hasText: '2e secondaire' }).first().waitFor();
    check('la publication prévient l’enseignante, qui voit la classe dans sa semaine', await teacher.locator('.week .lesson.add').count() === 0);
    await shot(teacher, 'horaire-enseignante');

    // L'élève et le parent, sur téléphone.
    await pupil.goto(BASE); await pupil.getByRole('link', { name: 'Semaine', exact: true }).click(); await pupil.waitForSelector('.day-view');
    await pupil.getByRole('button', { name: 'Lun', exact: true }).click(); await pupil.locator('.day-view .lesson', { hasText: 'Mathématiques' }).waitFor();
    check('l’élève consulte un jour à la fois', await pupil.locator('.week').isHidden() && await fits(pupil));
    await parent.waitForFunction(() => navigator.serviceWorker.ready.then(() => Boolean(navigator.serviceWorker.controller)));
    await parent.getByRole('link', { name: 'Semaine', exact: true }).click(); await parent.locator('.day-view').waitFor();
    await parent.context().setOffline(true); await parent.reload(); await text(parent, 'Hors connexion. Données du').waitFor();
    await parent.getByRole('button', { name: 'Mar', exact: true }).click();
    check('le parent lit l’horaire sans réseau', await parent.locator('.day-view .lesson').count() > 0);
    await parent.context().setOffline(false);

    // Un changement après publication n'est annoncé que sur décision de la direction.
    await page.goto(`${BASE}/emploi-du-temps`); await page.getByRole('link', { name: '4e secondaire', exact: true }).click();
    await cell('lundi', '9h10').click(); await page.fill('dialog [name=room]', 'Laboratoire'); await button(page, 'Enregistrer').click(); await text(page, 'Modifié, non annoncé').waitFor();
    await button(page, 'Annoncer les changements').click(); await toast(page, 'Changements annoncés'); await bell(pupil, 'Emploi du temps modifié');
    await pupil.getByRole('button', { name: /^Notifications/ }).click(); await pupil.getByRole('button', { name: 'Lun', exact: true }).click();
    check('l’élève est prévenu et voit la nouvelle salle', await pupil.locator('.day-view .lesson', { hasText: 'Laboratoire' }).count() === 1);
    await cell('lundi', '9h10').click(); await button(page, 'Retirer de la semaine').click(); await toast(page, 'Cours retiré'); await page.getByRole('button', { name: 'Ajouter un cours, lundi à 9h10' }).first().waitFor();
    check('un cours retiré libère la case', true);
    await page.setViewportSize({ width: 360, height: 740 }); await page.locator('.day-view').waitFor();
    check('la direction compose aussi sur un petit écran', await fits(page) && await page.locator('.day-view .lesson.add').count() > 0);
  },

  async 'consultation hors connexion et deconnexion'({ login, check, BASE }) {
    const page = await login(KABEYA, { ...PHONE, serviceWorkers: 'allow' });
    await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => Boolean(navigator.serviceWorker.controller)));
    await page.getByRole('link', { name: 'Résultats et bulletins' }).click(); await page.waitForSelector('.panel table');
    await page.context().setOffline(true);
    await page.reload(); await text(page, 'Hors connexion. Données du').waitFor();
    check('résultats lisibles sans réseau, avec la date de la copie', await page.locator('.panel table tbody tr').count() > 0);
    await page.context().setOffline(false);
    await page.goto(`${BASE}/compte`); await button(page, 'Se déconnecter de cet appareil').click(); await page.waitForSelector('[name=password]');
    const left = await page.evaluate(() => new Promise((ok) => { const r = indexedDB.open('edumanage', 1); r.onsuccess = () => { const q = r.result.transaction('cache').objectStore('cache').count(); q.onsuccess = () => ok(q.result); }; }));
    check('aucune donnée ne reste sur le téléphone après déconnexion', left === 0);
    await page.context().setOffline(true); await page.goto(BASE); await text(page, 'Pas de connexion').waitFor();
    check('rien n’est consultable hors connexion après déconnexion', true);
  },

  async 'petit ecran'({ login, check, BASE }) {
    await Promise.all([[ADMIN, 12], [KALALA, 7], [KABEYA, 3], [SARAH, 3]].map(async ([who, count]) => {
      const page = await login(who, PHONE);
      await button(page, 'Menu').click();
      const links = await page.locator('.sidebar nav a').evaluateAll((l) => l.map((a) => a.getAttribute('href')));
      check(`${who} : ${count} rubriques accessibles sur mobile`, links.length === count);
      for (const href of links) {
        await page.goto(BASE + href); await page.waitForSelector('.page-heading'); await page.waitForLoadState('networkidle');
        const wide = await page.evaluate(() => [...document.querySelectorAll('.main *, .tabbar *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > 361 && !e.closest('.children, .tabs, .table-wrap, .toolbar'); }).map((e) => `${e.tagName}.${e.className}`).slice(0, 3));
        check(`${who} ${href} : rien ne dépasse (${wide})`, wide.length === 0 && await page.evaluate(() => innerWidth) === 360);
        const small = await page.evaluate(() => [...document.querySelectorAll('.main button, .main select, .main input:not([type=checkbox]):not([type=radio]), .tabbar a')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height < 32 && !e.classList.contains('link'); }).map((e) => `${e.tagName}.${e.className} ${e.getBoundingClientRect().height}`).slice(0, 3));
        check(`${who} ${href} : boutons assez grands (${small})`, small.length === 0);
      }
    }));
  },
};

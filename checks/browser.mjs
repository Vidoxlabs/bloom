import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startDemo } from './network.mjs';

test('first-run choices recover from a rejected answer and reload', async t => {
  const host = await startDemo(t, { demo: false });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(host);
  await page.getByRole('button', { name: 'Advanced setup', exact: true }).click({ timeout: 3000 });
  const begin = page.getByRole('button', { name: /Begin setup/ }).first();
  await begin.click({ timeout: 3000 });
  const localModel = page.getByRole('button', { name: /Use a model on this machine/ });
  await localModel.waitFor({ timeout: 3000 });
  const answer = page.getByLabel('Your answer');
  await answer.fill('99');
  await answer.press('Enter');
  await page.getByText('Enter the numbers of your choices, separated by spaces.').waitFor({ timeout: 3000 });
  assert.equal(await localModel.isEnabled(), true);
  assert.equal(await begin.isEnabled(), false);

  await page.reload();
  await page.getByRole('button', { name: 'Advanced setup', exact: true }).click({ timeout: 3000 });
  await localModel.waitFor({ timeout: 3000 });
  assert.equal(await localModel.isEnabled(), true);
  assert.equal(await begin.isEnabled(), false);
});

test('first-run reload resumes model configuration after the last answer', async t => {
  const host = await startDemo(t, { demo: false });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(host);
  await page.getByRole('button', { name: 'Advanced setup', exact: true }).click({ timeout: 3000 });
  const answer = page.getByLabel('Your answer');
  const lines = ['1', '3', '1', '5', '2', '', '4', 'Scout', 'Curious', 'Summarize', '1'];
  for (const line of lines) {
    await answer.fill(line, { timeout: 3000 });
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === '/api/setup/answer', { timeout: 3000 }),
      answer.press('Enter'),
    ]);
  }
  const route = page.getByRole('heading', { name: 'A model on this machine' });
  await route.waitFor({ timeout: 3000 });
  await page.reload();
  await page.getByRole('button', { name: 'Resume advanced setup', exact: true }).click({ timeout: 3000 });
  await route.waitFor({ timeout: 3000 });
  assert.equal(await answer.isHidden(), true);
});

test('Guide is the first screen and a keyboard turn is replayed after reload', async t => {
  const host = await startDemo(t, { demo: false });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(host);
  await page.getByRole('heading', { name: 'Guide', exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await page.getByText(/^Welcome. I’m Guide/).count(), 1);
  await page.getByRole('button', { name: 'Connect a model' }).waitFor();
  assert.equal(await page.getByRole('button', { name: /Begin setup/ }).count(), 0);
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await page.waitForFunction(() => !document.getElementById('send').disabled, { timeout: 5000 });
  const prompt = page.getByRole('textbox', { name: 'Message', exact: true });
  await prompt.focus();
  await page.keyboard.type('How do I connect a model?');
  await page.keyboard.press('Enter');
  await page.getByRole('log', { name: 'Chat history' }).getByText(/This is a scripted demo/).waitFor({ timeout: 5000 });
  await page.reload();
  await page.getByRole('log', { name: 'Chat history' }).getByText(/This is a scripted demo/).waitFor({ timeout: 5000 });
  assert.equal(await page.getByText(/^Welcome. I’m Guide/).count(), 0);
  assert.equal(await send.count(), 1);
  assert.deepEqual(errors, []);
});

test('advanced setup shows load errors visibly and activates a finished route on Back', async t => {
  const host = await startDemo(t, { demo: false });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(host);
  await page.route('**/api/setup', route => route.fulfill({
    status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Setup store unavailable' }),
  }), { times: 1 });
  await page.getByRole('button', { name: 'Advanced setup', exact: true }).click({ timeout: 3000 });
  const setupError = page.locator('#first-run-error');
  await setupError.waitFor({ state: 'visible', timeout: 3000 });
  assert.equal(await setupError.innerText(), 'Setup store unavailable');
  await page.getByRole('button', { name: 'Back to workspace', exact: true }).click({ timeout: 3000 });

  await page.getByRole('button', { name: 'Advanced setup', exact: true }).click({ timeout: 3000 });
  let answerPosts = 0;
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/setup/answer') answerPosts += 1;
  });
  const answer = page.getByLabel('Your answer');
  for (const line of ['1', '3', '1', '5', '2', '', '4', 'Scout', 'Curious', 'Summarize', '1']) {
    await answer.fill(line, { timeout: 3000 });
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/setup/answer', { timeout: 3000 }),
      answer.press('Enter'),
    ]);
  }
  assert.equal(answerPosts, 11);
  await page.getByRole('heading', { name: 'A model on this machine' }).waitFor({ timeout: 3000 });
  const loopback = ['127', '0', '0', '1'].join('.');
  await page.locator('#first-run-endpoint').fill('http://' + loopback + '/v1');
  await page.locator('#first-run-model').fill('fixture-local');
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/setup/route', { timeout: 3000 }),
    page.getByRole('button', { name: 'Save the route', exact: true }).click({ timeout: 3000 }),
  ]);
  await page.getByText('Setup is finished.').waitFor({ timeout: 3000 });
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/info', { timeout: 3000 }),
    page.getByRole('button', { name: 'Back to workspace', exact: true }).click({ timeout: 3000 }),
  ]);
  await page.locator('#guide-model-panel').waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.locator('#advanced-setup').isHidden(), true);
  assert.notEqual(await page.locator('#runtime').innerText(), 'Scripted demo');
  assert.equal(await page.locator('#kind option[value="direct"]').count(), 1);
});

test('a person can brief a team, open its reviewed file and return on a phone', async t => {
  const host = await startDemo(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:1000}});
  const errors = [];
  page.on('pageerror',error => errors.push(error.message));
  await page.goto(host);
  await page.getByRole('heading',{name:'What should we work on?',exact:true}).waitFor();
  await page.getByRole('button',{name:'Create a coding session',exact:true}).click();
  assert.equal(await page.locator('#kind').inputValue(),'direct');
  assert.equal(await page.locator('#create-session').innerText(),'Create coding session');
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Create a team',exact:true}).click();
  assert.equal(await page.locator('#kind').inputValue(),'team');
  for (const [label, hint] of [['Head agent name','Plans the work and assigns it to specialists.'],['Jurisdiction','What this agent is responsible for.']]) {
    assert.equal(await page.locator('#session-form').getByLabel(label,{exact:true}).evaluate(field => document.getElementById(field.getAttribute('aria-describedby')).textContent),hint);
  }
  await page.getByLabel('Head agent name',{exact:true}).fill('Desk lead');
  await page.getByRole('button',{name:'Create team',exact:true}).click();
  assert.equal(await page.locator('#session-path').isHidden(),true);
  await page.locator('summary', {hasText: /^Files$/}).click();
  await page.getByRole('heading',{name:'Shared desktop',exact:true}).waitFor();
  await page.getByText('Files every agent on this computer can open and reuse.').waitFor();
  assert.match(await page.locator('#members summary').first().innerText(),/^Desk lead · Head agent$/);
  await page.getByRole('button',{name:'Add file',exact:true}).click();
  const sourceTitle = 'Field notebook — observations from the first four greenhouse samples';
  await page.getByLabel('Title',{exact:true}).fill(sourceTitle);
  await page.getByLabel('Or paste text').fill('Four samples were collected.');
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await page.getByRole('button',{name:'Try a sample task',exact:true}).click();
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.getByRole('button',{name:/Open Assembler/}).click();
  await page.locator('#reader[open]').waitFor();
  assert.match(await page.locator('#reader-body').innerText(),/Field notebook/);
  await page.getByRole('dialog').getByRole('button',{name:sourceTitle,exact:true}).click();
  await page.getByRole('heading',{name:sourceTitle,exact:true}).waitFor();
  assert.equal(await page.locator('#reader-body').innerText(),'Four samples were collected.');
  await page.getByRole('button',{name:'Close',exact:true}).last().click();
  await page.reload();
  await page.locator('summary', {hasText: /^Files$/}).click();
  await page.getByRole('button',{name:'Open Assembler · Reviewed guide',exact:true}).waitFor();
  assert.match(await page.locator('#usage summary').innerText(), /4\/6 model calls · tokens unreported/);
  assert.equal(await page.locator('#usage-heading').isVisible(),true);
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => document.fonts.check('16px Geist')),true);
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true);
    if (width === 390) await page.getByRole('button', { name: 'Menu' }).click();
    const actionLines = await page.locator('#files .text-button').evaluateAll(buttons => buttons.map(button => {
      const label = document.createRange();
      label.selectNodeContents(button);
      return label.getClientRects().length;
    }));
    assert.deepEqual(actionLines, [1, 1, 1, 1], 'Each Open action fits on one line beside its filename');
    const contrast = await page.evaluate(() => {
      function luminance(rgb) {
        const parts = rgb.match(/[\d.]+/g).slice(0,3).map(v => Number(v)/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
        return .2126*parts[0]+.7152*parts[1]+.0722*parts[2];
      }
      const root = getComputedStyle(document.documentElement);
      const button = getComputedStyle(document.querySelector('#send'));
      const hint = getComputedStyle(document.querySelector('.hint'));
      const rail = getComputedStyle(document.querySelector('.activity'));
      const ratio = (a, b) => (Math.max(luminance(a), luminance(b))+.05)/(Math.min(luminance(a), luminance(b))+.05);
      return [ratio(button.color, button.backgroundColor), ratio(hint.color, rail.backgroundColor), root.fontFamily.startsWith('Geist')];
    });
    assert.ok(contrast[0] >= 4.5 && contrast[1] >= 4.5 && contrast[2]);
    if (process.env.BLOOM_UI_EVIDENCE) {
      mkdirSync(process.env.BLOOM_UI_EVIDENCE,{recursive:true});
      await page.screenshot({path:join(process.env.BLOOM_UI_EVIDENCE,'team-'+width+'.png'),fullPage:true});
    }
  }
  await page.setViewportSize({width:1440,height:900});
  assert.deepEqual(await page.locator('#files .folder').allInnerTexts(), ['Guides','Research']);
  await page.locator('#files li', {hasText:'Assembler · Reviewed guide'}).getByRole('checkbox').check();
  await page.getByLabel('Message').fill('Tighten the guide.');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.getByText('I revised the guide; the earlier version stays in its history.').waitFor();
  const revisedRow = page.locator('#files li', {hasText:'Assembler · Reviewed guide'});
  assert.equal(await revisedRow.count(), 1, 'the desktop lists only the newest revision');
  assert.match(await revisedRow.innerText(), /v2/);
  await revisedRow.getByRole('button',{name:'Open',exact:true}).click();
  await page.locator('#reader[open]').waitFor();
  assert.match(await page.locator('#reader-lineage').innerText(), /Guides · Revision 2/);
  await page.getByRole('button',{name:/^Revision 1 · Assembler · Reviewed guide/}).click();
  await page.locator('#reader-lineage').filter({hasText:'Guides · Revision 1'}).waitFor();
  if (process.env.BLOOM_UI_EVIDENCE) await page.screenshot({path:join(process.env.BLOOM_UI_EVIDENCE,'revision-history.png')});
  await page.getByRole('button',{name:'Close',exact:true}).last().click();

  // Persona library: save a specialist once, and any head agent can recruit it.
  const library = page.locator('details.personas');
  await library.locator('summary').click();
  await library.getByText('Saved specialists any head agent can recruit by name.').waitFor();
  await library.getByRole('button',{name:'New persona',exact:true}).click();
  const personaForm = page.locator('#persona-dialog[open]');
  await personaForm.getByRole('heading',{name:'New persona',exact:true}).waitFor();
  assert.equal(await personaForm.getByLabel('Model',{exact:true}).evaluate(field => document.getElementById(field.getAttribute('aria-describedby')).textContent),"Leave blank to use the team's model.");
  await personaForm.getByLabel('Name',{exact:true}).fill('Iris');
  await personaForm.getByLabel('Jurisdiction',{exact:true}).fill('Find primary sources and quote them exactly.');
  await personaForm.getByLabel('Voice',{exact:true}).fill('Curious and exact.');
  await personaForm.getByRole('combobox',{name:/^Stage/}).selectOption('research');
  await personaForm.getByRole('button',{name:'Save',exact:true}).click();
  await library.getByText('Iris · Research',{exact:true}).waitFor();
  await page.getByLabel('Message').fill('Research the notebook again.');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.getByText('I assigned three steps and recruited Iris from the persona library.').waitFor();
  await page.locator('#members summary',{hasText:/^Iris · Research$/}).waitFor();
  const reviewer = page.locator('#members details',{hasText:'Reviewer · Review'});
  await reviewer.locator('summary').click();
  await reviewer.getByRole('button',{name:'Save as persona',exact:true}).click();
  assert.equal(await personaForm.getByLabel('Name',{exact:true}).inputValue(),'Reviewer');
  assert.equal(await personaForm.getByRole('combobox',{name:/^Stage/}).inputValue(),'review');
  await personaForm.getByRole('button',{name:'Save',exact:true}).click();
  await library.getByText('Reviewer · Review',{exact:true}).waitFor();

  await page.locator('#new-session').click();
  await page.getByLabel('Head agent name',{exact:true}).fill('Second desk');
  await page.getByRole('button',{name:'Create team',exact:true}).click();
  await page.getByRole('heading',{name:'Second desk',exact:true}).waitFor();
  await library.getByRole('button',{name:'Add Reviewer to team',exact:true}).click();
  await page.locator('#members summary',{hasText:/^Reviewer · Review$/}).waitFor();
  await library.getByRole('button',{name:'Edit Iris',exact:true}).click();
  await personaForm.getByRole('heading',{name:'Edit Iris',exact:true}).waitFor();
  page.once('dialog',dialog => dialog.accept());
  await personaForm.getByRole('button',{name:'Delete',exact:true}).click();
  await library.getByText('Iris · Research',{exact:true}).waitFor({state:'detached'});
  if (process.env.BLOOM_UI_EVIDENCE) await page.screenshot({path:join(process.env.BLOOM_UI_EVIDENCE,'persona-library.png')});

  // Team memory: rules always apply, facts only when relevant, agent suggestions wait for Keep.
  await page.getByRole('button',{name:'Add note',exact:true}).click();
  const noteForm = page.locator('#editor[open]');
  assert.equal(await noteForm.getByLabel('Always use').isChecked(),true);
  assert.equal(await noteForm.getByLabel('Always use').evaluate(field => document.getElementById(field.getAttribute('aria-describedby')).textContent),'Turn off to use this note only when it matches the task.');
  await page.getByLabel('What should this team remember?').fill('Write in British English.');
  await noteForm.getByRole('button',{name:'Save',exact:true}).click();
  await page.getByRole('button',{name:'Add note',exact:true}).click();
  await page.getByLabel('What should this team remember?').fill('Invoices go to the finance inbox.');
  await noteForm.getByLabel('Always use').uncheck();
  await noteForm.getByRole('button',{name:'Save',exact:true}).click();
  await page.locator('#notes li',{hasText:'Invoices go to the finance inbox.'}).getByText('Used when relevant').waitFor();
  await page.locator('#files li',{hasText:sourceTitle}).getByRole('checkbox').check();
  await page.getByLabel('Message').fill('Summarise the greenhouse samples.');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  const used = page.locator('#tools details').first();
  await used.locator('summary',{hasText:/^Researcher · 1 of 2 notes used$/}).waitFor();
  await used.locator('summary').click();
  await used.getByText('Always · Write in British English.').waitFor();
  await page.getByRole('heading',{name:'Suggested by agents',exact:true}).waitFor();
  await page.getByText('Agents never use a suggestion until you keep it.').waitFor();
  await page.getByRole('button',{name:/^Keep suggestion: Field notebook/}).click();
  await page.locator('#notes li',{hasText:'is a source this team has worked from.'}).getByText(/Suggested by Researcher/).waitFor();
  assert.equal(await page.getByRole('heading',{name:'Suggested by agents'}).count(),0);
  await page.locator('#notes li',{hasText:'Write in British English.'}).getByRole('button',{name:'Correct',exact:true}).click();
  await noteForm.getByRole('heading',{name:'Correct a note',exact:true}).waitFor();
  await page.getByLabel('What should the team remember instead?').fill('Write in American English.');
  await noteForm.getByRole('button',{name:'Save',exact:true}).click();
  await page.locator('#notes li',{hasText:'Write in American English.'}).getByText('Always used · Corrected').waitFor();
  const forgottenNote = page.locator('#notes li',{hasText:'Invoices go to the finance inbox.'});
  await forgottenNote.getByRole('button',{name:'Forget',exact:true}).click();
  await forgottenNote.waitFor({state:'detached'});

  // Team to team: the second desk asks Desk lead a question and both conversations show it.
  await page.getByLabel('Message').fill('Ask Desk lead before starting.');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.locator('.is-crossteam',{hasText:'Question for Desk lead'}).waitFor();
  await page.locator('.is-crossteam',{hasText:'From team Desk lead'}).getByText(/^From our side:/).waitFor();
  await page.getByText('Turn ended').waitFor();
  await page.locator('#plan li',{hasText:'Desk lead · Answering'}).waitFor();
  if (process.env.BLOOM_UI_EVIDENCE) await page.screenshot({path:join(process.env.BLOOM_UI_EVIDENCE,'team-question.png')});
  await page.getByRole('button',{name:'Desk lead',exact:true}).click();
  await page.getByRole('heading',{name:'Desk lead',exact:true}).waitFor();
  await page.locator('.is-crossteam',{hasText:'From team Second desk'}).waitFor();
  await page.locator('.is-crossteam',{hasText:'Question for Second desk'}).waitFor();
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true);
  }
  assert.deepEqual(errors,[]);
});

<<<<<<< HEAD
test('Guide personalizes an assistant in chat, picks autonomy explicitly, and hands off own-key setup', async t => {
  const host = await startDemo(t, { demo: false });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  const postPersonalization = () => page.waitForResponse(
    response => new URL(response.url()).pathname === '/api/personalization' && response.request().method() === 'POST',
    { timeout: 3000 },
  );

  await page.goto(host);
  await page.locator('#autonomy-chip').filter({ hasText: 'Starter safety · Level 2' }).waitFor({ timeout: 3000 });
  await Promise.all([postPersonalization(), page.getByRole('button', { name: 'Skip for now', exact: true }).click({ timeout: 3000 })]);
  await Promise.all([postPersonalization(), page.getByRole('button', { name: 'Resume personalization', exact: true }).click({ timeout: 3000 })]);

  await page.locator('#guide-personalization-panel input[type="text"]').fill('Kai');
  await Promise.all([postPersonalization(), page.locator('#guide-personalization-panel button[type="submit"]').click({ timeout: 3000 })]);
  await Promise.all([postPersonalization(), page.getByRole('button', { name: 'Pause for later', exact: true }).click({ timeout: 3000 })]);
  await page.getByText('Personalization is paused at your saved step.').waitFor({ timeout: 3000 });

  await page.reload();
  await Promise.all([postPersonalization(), page.getByRole('button', { name: 'Resume personalization', exact: true }).click({ timeout: 3000 })]);
  await page.locator('#guide-personalization-panel input[type="text"]').fill('Organize project notes');
  await Promise.all([postPersonalization(), page.locator('#guide-personalization-panel button[type="submit"]').click({ timeout: 3000 })]);

  await Promise.all([postPersonalization(), page.locator('#guide-personalization-panel .personalization-choices button', { hasText: /API key/i }).click({ timeout: 3000 })]);
  await page.locator('#guide-personalization-panel code', { hasText: 'bloom setup --own-key' }).waitFor({ timeout: 3000 });
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  await Promise.all([postPersonalization(), page.locator('#guide-personalization-panel .personalization-choices button').first().click({ timeout: 3000 })]);

  await page.locator('#autonomy-chip').click({ timeout: 3000 });
  await page.locator('#workspace-settings button').first().waitFor({ timeout: 3000 });
  assert.equal(await page.locator('#workspace-settings button[aria-pressed="true"]').count(), 0);
  await Promise.all([postPersonalization(), page.locator('#workspace-settings button', { hasText: /^3\. Check in/ }).click({ timeout: 3000 })]);
  await page.locator('#autonomy-chip').filter({ hasText: 'Check in · Level 3' }).waitFor({ timeout: 3000 });

  for (let step = 0; step < 8; step++) {
    const finish = page.locator('#guide-personalization-panel .personalization-choices button', { hasText: 'Finish with a simple view' });
    if (await finish.count()) {
      await Promise.all([postPersonalization(), finish.click({ timeout: 3000 })]);
      break;
    }
    await Promise.all([postPersonalization(), page.getByRole('button', { name: 'Skip this question', exact: true }).click({ timeout: 3000 })]);
  }

  await page.locator('#session-title').filter({ hasText: 'Kai' }).waitFor({ timeout: 3000 });
  assert.equal(await page.locator('#guide-model-panel').isVisible(), true);
  await page.getByLabel('Message').fill('Hi Kai');
  await page.getByRole('button', { name: 'Send', exact: true }).click({ timeout: 3000 });
  await page.locator('.message.is-assistant header').filter({ hasText: 'Kai' }).waitFor({ timeout: 3000 });
  assert.deepEqual(errors, []);
});

test('keyboard controls, theme contrast and approval decisions work in the workspace', async t => {
  const host = await startDemo(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ colorScheme: 'dark', reducedMotion: 'reduce', viewport: { width: 390, height: 880 } });
  await page.goto(host);
  const navigation = page.getByRole('complementary', { name: 'Workspace navigation' });
  const menu = page.getByRole('button', { name: 'Menu' });
  assert.equal(await navigation.isHidden(), true);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Skip to chat');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'workspace-chat');
  assert.equal(await page.locator('#workspace-chat').evaluate(element => getComputedStyle(element).outlineStyle), 'solid');
  await menu.focus();
  await page.keyboard.press('Enter');
  assert.equal(await menu.getAttribute('aria-expanded'), 'true');
  await navigation.getByRole('button', { name: 'New workspace' }).focus();
  await page.keyboard.press('Escape');
  assert.equal(await menu.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'navigation-toggle');

  await page.setViewportSize({ width: 1360, height: 860 });
  await page.getByRole('button', { name: 'Create a coding session' }).click();
  await page.getByRole('button', { name: 'Create coding session', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message' });
  await page.waitForFunction(() => !document.getElementById('send').disabled);
  await composer.focus();
  await page.keyboard.type('Read the notes.');
  await page.keyboard.press('Enter');
  const approval = page.getByRole('article', { name: 'Approval needed Read workspace notes' });
  await approval.waitFor();
  assert.equal(await approval.getByText('Scripted demo approval').isVisible(), true);
  assert.equal(await approval.getByRole('button', { name: 'Allow once' }).isVisible(), true);
  async function contrastRatios() {
    return page.evaluate(() => {
      function luminance(rgb) {
        const linear = rgb.match(/[\d.]+/g).slice(0, 3).map(value => {
          const channel = Number(value) / 255;
          return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
        });
        return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
      }
      function ratio(first, second) {
        const foreground = luminance(first);
        const background = luminance(second);
        return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
      }
      const root = getComputedStyle(document.documentElement);
      const panel = getComputedStyle(document.querySelector('.approval'));
      const setting = getComputedStyle(document.querySelector('.approval-setting'));
      const action = getComputedStyle(document.querySelector('.approval-actions .primary'));
      return [ratio(root.color, root.backgroundColor), ratio(setting.color, panel.backgroundColor),
        ratio(action.color, action.backgroundColor), ratio(action.borderColor, action.backgroundColor)];
    });
  }
  for (const theme of ['dark', 'light']) {
    await page.getByLabel('Theme').selectOption(theme);
    const ratios = await contrastRatios();
    assert.ok(ratios.slice(0, 3).every(ratio => ratio >= 4.5) && ratios[3] >= 3, `${theme} ${JSON.stringify(ratios)}`);
  }
  await approval.getByRole('button', { name: 'Refuse' }).focus();
  await page.keyboard.press('Enter');
  await page.getByText('The demo action was declined.').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'prompt');
  await page.reload();
  await page.getByText('The demo action was declined.').waitFor();
  assert.equal(await page.getByLabel('Theme').inputValue(), 'light');
});

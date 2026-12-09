import { expect, test } from '@playwright/test';
import {
  answerCurrentExercise,
  barValue,
  courseUnits,
  currentExercise,
  installFakeRecognition,
  lessonCount,
  metCard,
  queueSpeech,
  removeRecognitionAndRecorder,
  seedSettings,
  seedState,
} from './helpers';

/** The results screen: title, the four counting tiles and what the learner can now say. */
async function expectResults(page: import('@playwright/test').Page, countLabel = 'New words') {
  await expect(page.getByRole('heading', { name: 'Lesson complete!' })).toBeVisible();
  for (const label of ['Total XP', 'Accuracy', 'Time', countLabel]) await expect(page.locator('.rs-tile .rs-label', { hasText: label })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Now you can say' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review lesson' })).toBeVisible();
  await expect(page.getByText('See you tomorrow?')).toBeVisible();
  await expect(page.locator('.rs-day.tomorrow')).toHaveCount(1);
}

/**
 * Plays a lesson to its end, answering every step correctly. A situation or sentence lesson is
 * taught in parts: after each part but the last, its "Part k of n done" screen must show, and
 * "Continue to part k+1" carries on. Returns every exercise kind met and the parts seen.
 */
async function playWholeLesson(page: import('@playwright/test').Page, maxSteps: number): Promise<{ kinds: Set<string>; parts: number }> {
  const kinds = new Set<string>();
  let parts = 1;
  for (let i = 0; i < maxSteps; i++) {
    const k = await answerCurrentExercise(page);
    if (k) {
      kinds.add(k);
      continue;
    }
    const next = page.getByRole('button', { name: /^Continue to part \d+$/ });
    if (!(await next.count())) break;
    await expect(page.getByRole('heading', { name: new RegExp(`^Part ${parts} of \\d+ done$`) })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Lesson complete!' })).toHaveCount(0);
    await next.click();
    parts++;
    await page.locator('.session-body').first().waitFor();
  }
  return { kinds, parts };
}

test.describe('core flows', () => {
  test('first run: one welcome card, one tap to the first word, then every main area opens without console errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto('/');
    await expect(page.getByText(/Welcome to Leni Urdu Class\. I'm Leni/)).toBeVisible();
    // only the welcome card: no course list, no questionnaire
    await expect(page.getByText("Today's goal")).toHaveCount(0);
    await expect(page.getByRole('button', { name: "Let's start" })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'I already know some Urdu' })).toBeVisible();
    const first = courseUnits()[0].lessons[0];
    await expect(page.getByText(`Your first lesson: ${first.phrases.length} words, about 2 minutes.`)).toBeVisible();
    await page.getByPlaceholder('Your first name (optional)').fill('Sara');
    await page.getByRole('button', { name: 'Start my first lesson' }).click();
    await expect(page).toHaveURL(/#\/lesson\/w1/);
    await expect(page.locator('.ex-kicker')).toHaveText('New word'); // the lesson started straight away
    await expect(page.locator('.word-pic')).toHaveText('🙏');
    await page.goto('/#/learn');
    await expect(page.getByText(/Welcome to Leni Urdu Class/)).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Sounds & reading guide' })).toBeVisible();

    const nav = page.locator('.bottom-nav');
    for (const [label, heading] of [
      ['Practice', 'Practice'],
      ['Speak', 'Speak'],
      ['Talk', 'Conversations'],
      ['Words', 'Vocabulary'],
    ]) {
      await nav.getByRole('link', { name: label }).click();
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    }
    await page.goto('/#/progress');
    await expect(page.getByRole('heading', { level: 1, name: 'Progress' })).toBeVisible();
    await page.goto('/#/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('completes the "Introducing Yourself" lesson and progress survives a reload', async ({ page }) => {
    await installFakeRecognition(page);
    await seedSettings(page, { learnerName: 'Sara', learnerGender: 'feminine', recognitionConsent: 'granted' });
    await page.goto('/#/lesson/l1-intro');
    await page.getByRole('button', { name: 'Start lesson' }).click();
    const { kinds, parts } = await playWholeLesson(page, 120);
    expect(parts).toBeGreaterThan(1); // taught in short parts
    await expectResults(page, 'Spoken');
    for (const k of ['intro', 'mcq', 'listen', 'match', 'order', 'translate', 'complete', 'fill', 'repeat', 'spokenQA', 'readAloud']) expect(kinds).toContain(k);
    await expect(page.locator('.rs-tile.acc b')).toHaveText('100%'); // all first-try correct (counts up)
    await expect(page.locator('.rs-tile.acc .rs-word')).toHaveText('Perfect');

    const xp = await page.evaluate(() => JSON.parse(localStorage.getItem('bolo-urdu:v1')!).xp);
    expect(xp).toBeGreaterThan(0);
    await page.reload();
    await page.goto('/#/learn');
    await expect(page.getByText(`${xp}`, { exact: true })).toBeVisible();
    await expect(page.getByText(`1/${lessonCount()}`)).toBeVisible();
  });

  test('first word lesson: short, with pictures, a pairs game and a results screen that counts up', async ({ page }) => {
    await installFakeRecognition(page);
    await seedSettings(page, { recognitionConsent: 'granted' });
    const w1 = courseUnits()[0].lessons[0];
    await page.goto('/#/learn');
    await page.getByRole('link', { name: new RegExp(w1.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).first().click();
    await page.getByRole('button', { name: 'Start lesson' }).click();
    await expect(page.locator('.ex-kicker')).toHaveText('New word');
    await expect(page.locator('.word-pic')).toHaveText('🙏');
    // no step counter in lessons: the bar starts with a sliver of colour
    await expect(page.locator('.session-top .session-count')).toHaveCount(0);
    const start = await barValue(page);
    expect(start).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Continue' }).click();
    // step 2 is a picture question (no microphone this early)
    await expect(page.locator('.session-body .options button.option.picture').first()).toBeVisible();
    expect(await page.locator('.session-body .options button.option.picture').count()).toBeGreaterThanOrEqual(2);
    await expect(page.locator('.ex-kicker', { hasText: 'Repeat after me' })).toHaveCount(0);
    expect(await barValue(page)).toBeGreaterThan(start);
    const kinds = new Set<string>(['intro']); // the one intro card was checked and passed above ('New word' kicker + picture)
    let last = 0;
    for (let i = 0; i < 60; i++) {
      if (await page.locator('.session-top').count()) {
        const v = await barValue(page);
        expect(v).toBeGreaterThanOrEqual(last); // never moves back
        last = v;
      }
      const k = await answerCurrentExercise(page);
      if (!k) break;
      kinds.add(k);
    }
    await expectResults(page);
    // the short first lesson: meet, work out, hear, pair and say (its exchanges come in later lessons)
    for (const k of ['intro', 'mcq', 'listen', 'match', 'say']) expect(kinds).toContain(k);
    await expect(page.locator('.rs-tile.count b')).toHaveText(String(w1.phrases.length));
    // asked once, after the very first lesson
    await expect(page.getByRole('group', { name: 'Daily goal' })).toBeVisible();
    // the scorecard: one tile per question, tap one to see it again
    await page.getByRole('button', { name: 'Review lesson' }).click();
    const tiles = page.locator('.rs-score-tile');
    expect(await tiles.count()).toBeGreaterThan(3);
    await tiles.first().click();
    await expect(page.locator('.rs-score-detail')).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();
    const cards = await page.evaluate(() => JSON.parse(localStorage.getItem('bolo-urdu:v1')!).cards);
    for (const p of w1.phrases) expect(cards[p.id].correct, p.id).toBeGreaterThan(0);
  });

  test('tap the pairs: a wrong pair is remembered but never fails the step', async ({ page }) => {
    await installFakeRecognition(page);
    await seedSettings(page, { recognitionConsent: 'granted' });
    await page.goto('/#/lesson/w1');
    await page.getByRole('button', { name: 'Start lesson' }).click();
    for (let i = 0; i < 30; i++) {
      if (await page.locator('.session-body [data-kind="match"]').count()) break;
      await answerCurrentExercise(page);
    }
    const ex = await currentExercise(page);
    expect(ex?.kind).toBe('match');
    const [a, b] = ex!.pairs!;
    const before = await barValue(page);
    // a deliberate wrong pair: English of one word, Urdu of another
    await page.locator(`.session-body button.pl-match[data-side="en"][data-pair="${a.phraseId}"]`).click();
    await page.locator(`.session-body button.pl-match[data-side="ur"][data-pair="${b.phraseId}"]`).click();
    await expect(page.getByText('Not quite')).toHaveCount(0);
    await expect(page.locator('.session-foot.sx-sheet')).toHaveCount(0);
    expect(await barValue(page)).toBe(before);
    const card = await page.evaluate((id) => JSON.parse(localStorage.getItem('bolo-urdu:v1')!).cards[id], a.phraseId);
    expect(card.incorrect).toBeGreaterThanOrEqual(1);
    // now every pair, correctly: the step passes
    for (const p of ex!.pairs!) {
      await page.locator(`.session-body button.pl-match[data-side="en"][data-pair="${p.phraseId}"]`).click();
      await page.locator(`.session-body button.pl-match[data-side="ur"][data-pair="${p.phraseId}"]`).click();
    }
    await expect(page.locator('.session-foot.correct')).toBeVisible();
    await page.getByRole('button', { name: 'Continue' }).click();
    // the bar moved on, and the word is in the lesson's missed words at the end
    expect(await barValue(page)).toBeGreaterThan(before);
    for (let i = 0; i < 40; i++) if (!(await answerCurrentExercise(page))) break;
    await expect(page.getByRole('heading', { name: 'Lesson complete!' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Practise these \d+ now$/ })).toBeVisible();
  });

  test('the Check button and the feedback sheet stay clear on a 375 x 667 screen; Enter checks and continues', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await seedSettings(page);
    await page.goto('/#/lesson/w1');
    await page.getByRole('button', { name: 'Start lesson' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.locator('.session-body .options button.option').first().click();
    const check = page.getByRole('button', { name: 'Check' });
    await expect(check).toBeEnabled();
    const uncovered = (sel: string) =>
      page.evaluate((s) => {
        const el = [...document.querySelectorAll('button')].find((b) => b.textContent!.trim() === s)!;
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return r.bottom <= window.innerHeight && r.top >= 0 && !!hit && el.contains(hit);
      }, sel);
    await expect.poll(() => uncovered('Check')).toBe(true);
    await page.locator('.session-body').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.session-foot.sx-sheet')).toBeVisible();
    await expect(page.locator('.session-foot.sx-sheet')).toHaveAttribute('class', /correct|wrong/);
    // once the sheet has slid up, Continue is fully on screen and nothing lies over it
    await expect.poll(() => uncovered('Continue')).toBe(true);
    const sheetKind = await page.locator('.session-foot.sx-sheet').getAttribute('class');
    if (sheetKind?.includes('wrong')) await expect(page.getByText('Answer:')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('.session-foot.sx-sheet')).toHaveCount(0);
  });

  test('Building Blocks lesson 1: words, pattern, building sentences, conversation', async ({ page }) => {
    await installFakeRecognition(page);
    await seedSettings(page, { learnerName: 'Sara', learnerGender: 'feminine', recognitionConsent: 'granted' });
    await page.goto('/#/learn');
    await expect(page.getByText('I am…').first()).toBeVisible();
    await page.goto('/#/lesson/b1');
    await expect(page.getByText("The pattern you'll master")).toBeVisible();
    await page.getByRole('button', { name: 'Start lesson' }).click();
    const { kinds } = await playWholeLesson(page, 120);
    await expect(page.getByRole('heading', { name: 'Lesson complete!' })).toBeVisible();
    for (const k of ['dialogue', 'intro', 'pattern', 'order', 'say']) expect(kinds).toContain(k);
    const cards = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('bolo-urdu:v1')!).cards));
    expect(cards).toContain('w-khush');
    expect(cards).toContain('s-b1-3');
  });

  test('wrong answers are re-taught and asked again a few steps later; the bar waits', async ({ page }) => {
    await seedSettings(page);
    await page.goto('/#/lesson/l2-numbers');
    await page.getByRole('button', { name: 'Start lesson' }).click();
    // answer correctly up to the first choice or listening question
    for (let i = 0; i < 20; i++) {
      if (await page.locator('.session-body [data-kind="mcq"], .session-body [data-kind="listen"]').count()) break;
      await answerCurrentExercise(page);
    }
    const before = await barValue(page);
    // pick an option that is wrong (read the answer index from the page props)
    const ex = (await currentExercise(page))!;
    const wrongIndex = (ex.answer! + 1) % ex.options!.length;
    await page.locator('.session-body .options button.option').nth(wrongIndex).click();
    await page.getByRole('button', { name: 'Check' }).click();
    await expect(page.getByText('Not quite')).toBeVisible();
    await expect(page.locator('.session-foot.sx-sheet.wrong')).toBeVisible();
    await expect(page.locator('.leni-says')).toBeVisible(); // Leni explains the mix-up
    await expect(page.getByText("I'll bring it back in a moment.")).toBeVisible();
    // a wrong answer neither moves the bar back nor forward
    expect(await barValue(page)).toBe(before);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.locator('.ex-kicker')).toHaveText(/New (word|phrase)/); // re-taught straight away
    expect(await barValue(page)).toBe(before);
  });

  test('a lesson left part-way carries on from the same step', async ({ page }) => {
    await installFakeRecognition(page);
    await seedSettings(page, { recognitionConsent: 'granted' });
    await page.goto('/#/lesson/w1');
    await page.getByRole('button', { name: 'Start lesson' }).click();
    for (let i = 0; i < 8; i++) await answerCurrentExercise(page);
    const bar = await barValue(page);
    const at = (await currentExercise(page))!.id;
    await page.goto('/#/learn');
    await page.getByRole('link', { name: /Continue: Thank you, yes & no/ }).click();
    await expect(page.getByText(/You stopped at step 9 of \d+\. Carry on\?/)).toBeVisible();
    await page.getByRole('button', { name: 'Carry on' }).click();
    expect((await currentExercise(page))!.id).toBe(at);
    expect(await barValue(page)).toBe(bar);
    await expect(page.locator('.session-top .session-count')).toHaveCount(0);
  });

  test('a word unit gets a Review row after two of its lessons, and the review runs', async ({ page }) => {
    await installFakeRecognition(page);
    const wu1 = courseUnits().find((u) => u.id === 'wu1')!;
    const [l1, l2] = wu1.lessons;
    const done = { completedOn: '2026-01-01', bestAccuracy: 1, times: 1 };
    const cards = Object.fromEntries([...l1.phrases, ...l2.phrases].map((p) => [p.id, metCard(p.id, '2026-01-01')]));
    // one lesson done: no Review row yet
    await seedState(page, { lessons: { [l1.id]: done }, cards }, { recognitionConsent: 'granted' });
    await page.goto('/#/learn');
    await expect(page.getByRole('link', { name: `Review: ${wu1.title}` })).toHaveCount(0);
    await page.evaluate(
      ({ l2id, d }) => {
        const st = JSON.parse(localStorage.getItem('bolo-urdu:v1')!);
        st.lessons[l2id] = d;
        localStorage.setItem('bolo-urdu:v1', JSON.stringify(st));
      },
      { l2id: l2.id, d: done },
    );
    await page.reload();
    // word lessons show their pictures
    await expect(page.locator('.lp-emoji').first()).toBeVisible();
    const review = page.getByRole('link', { name: `Review: ${wu1.title}` });
    await expect(review).toBeVisible();
    await review.click();
    await expect(page).toHaveURL(/#\/practice\/unit-wu1$/);
    await expect(page.locator('.session')).toBeVisible();
    for (let i = 0; i < 40; i++) if (!(await answerCurrentExercise(page))) break;
    await expect(page.getByRole('heading', { name: `Review: ${wu1.title} done` })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to course' })).toBeVisible();
  });

  test('typed answers accept spelling variants but explain gender endings', async ({ page }) => {
    await seedSettings(page);
    await page.goto('/#/practice/recall');
    const prompt = page.locator('.ex-title');
    await expect(prompt).toBeVisible();
    // Answer whatever is asked using a spelling variant of the accepted answer when possible.
    const accepted: string[] = await page.evaluate(() => {
      const el = document.querySelector('.session-body > :not(.teacher):not(.test-head)')!;
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'))!;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let f: any = (el as any)[key];
      while (!f.memoizedProps?.ex) f = f.return;
      return f.memoizedProps.ex.accepted;
    });
    const variant = accepted[0].toLowerCase().replace(/[?.!,]/g, '').replace('{name}', 'Sara').replace(/aa/g, 'a').replace(/ee/g, 'i');
    await page.locator('textarea').fill(variant);
    await page.getByRole('button', { name: 'Check' }).click();
    await expect(page.locator('.session-foot.correct')).toBeVisible();
  });
});

test.describe('speaking', () => {
  test('asks for consent, shows a listening state, and reports recognition honestly', async ({ page }) => {
    await installFakeRecognition(page);
    await seedSettings(page);
    await page.goto('/#/speak/repeat/l1-intro');
    await page.getByRole('button', { name: 'Tap and speak' }).click();
    await expect(page.getByRole('dialog', { name: 'Use speech recognition?' })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __speechStarts: number }).__speechStarts)).toBe(0); // no mic before consent
    await page.getByRole('button', { name: 'Allow speech recognition' }).click();

    await queueSpeech(page, { alts: ['سنیے'] });
    await page.getByRole('button', { name: 'Tap and speak' }).click();
    await expect(page.getByText('Microphone on — speak now')).toBeVisible();
    await expect(page.getByText('We recognized your phrase.')).toBeVisible();
    await expect(page.getByText(/not a pronunciation score/)).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __speechLang: string }).__speechLang)).toBe('ur-PK');

    await queueSpeech(page, { alts: ['کیا حال ہے'] });
    await page.getByRole('button', { name: 'Tap to try again' }).click();
    await expect(page.getByText("Your spoken answer may be correct, but we couldn't verify it.")).toBeVisible();

    await queueSpeech(page, { error: 'no-speech' });
    await page.getByRole('button', { name: 'Tap to try again' }).click();
    await expect(page.getByText("We couldn't recognize that attempt.")).toBeVisible();

    await queueSpeech(page, { error: 'network' });
    await page.getByRole('button', { name: 'Tap to try again' }).click();
    await expect(page.getByText("Speech recognition couldn't reach its service.")).toBeVisible();
    await expect(page.getByText("This won't count against your progress.")).toBeVisible();

    // Recognition failures never change the review schedule
    const state = await page.evaluate(() => JSON.parse(localStorage.getItem('bolo-urdu:v1')!));
    expect(state.cards['p-suniye']).toBeUndefined();
    expect(state.speaking.recognitionErrors).toBe(1);
    expect(state.speaking.byPhrase['p-suniye'].attempts).toBe(3);
  });

  test('permission denial falls back to self-practice without re-prompting', async ({ page }) => {
    await installFakeRecognition(page);
    await seedSettings(page, { recognitionConsent: 'granted' });
    await page.goto('/#/speak/repeat/l1-intro');
    await queueSpeech(page, { error: 'not-allowed' });
    await page.getByRole('button', { name: 'Tap and speak' }).click();
    await expect(page.getByText('Microphone or speech recognition is blocked.')).toBeVisible();
    await page.getByRole('button', { name: 'Practise without the mic' }).click();
    await expect(page.getByText('Say it out loud now.')).toBeVisible();
    await page.getByRole('button', { name: '😊 Sounded right' }).click();
    await expect(page.getByText('Saved as practised.')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __speechStarts: number }).__speechStarts)).toBe(1);
  });

  test('works with no speech recognition and no recorder (self-check mode)', async ({ page }) => {
    await removeRecognitionAndRecorder(page);
    await seedSettings(page);
    await page.goto('/#/speak/repeat/l1-intro');
    await expect(page.getByRole('button', { name: 'Say it aloud' })).toBeVisible();
    await expect(page.getByText(/check yourself against the example/)).toBeVisible();
    await page.goto('/#/speak');
    await expect(page.getByText('Not available in this browser')).toBeVisible();
  });

  test('spoken question accepts alternative answers and any name', async ({ page }) => {
    await installFakeRecognition(page);
    // spoken questions open once the learner has reached their level
    await seedState(page, { placement: { date: '2026-01-01', level: 6 } }, { recognitionConsent: 'granted' });
    await page.goto('/#/speak/qa');
    await queueSpeech(page, { alts: ['میرا نام زینب ہے'] });
    await page.getByRole('button', { name: 'Tap and speak' }).click();
    await expect(page.getByText('We recognized your phrase.')).toBeVisible();
  });

  test('daily speaking challenge counts genuine attempts', async ({ page }) => {
    await installFakeRecognition(page);
    // the challenge uses words already taught: here, the newest five
    const met = ['v-shukriya', 'v-haan', 'v-nahi', 'v-suniye', 'v-ji'];
    await seedState(page, { cards: Object.fromEntries(met.map((id, i) => [id, metCard(id, `2026-01-0${i + 1}`)])) }, { recognitionConsent: 'granted' });
    await page.goto('/#/speak/game/daily');
    await queueSpeech(page, { alts: ['something else entirely'] });
    await page.getByRole('button', { name: 'Tap and speak' }).click();
    await expect(page.getByText('1/5 said aloud')).toBeVisible(); // rewarded even though not recognized
  });
});

test.describe('conversations', () => {
  test('a role-play branches on replies and can be completed', async ({ page }) => {
    await seedSettings(page);
    await page.goto('/#/talk/c-first-meeting');
    await page.getByRole('button', { name: /Khuda hafiz!/ }).click();
    await expect(page.getByText("❌ That doesn't fit")).toBeVisible();
    await page.getByRole('button', { name: 'Try another reply' }).click();
    for (const reply of [/^Ji, boliye/, /^Mera naam/, /^Main theek hoon, shukriya/, /^Mujhe samajh nahi aaya/, /^Main London se hoon/, /^Ji, phir milenge/]) {
      await page.getByRole('button', { name: reply }).click();
      await page.getByRole('button', { name: 'Continue' }).click();
    }
    await expect(page.getByRole('heading', { name: 'Conversation complete' })).toBeVisible();
    await expect(page.getByText('Natural replies')).toBeVisible();
  });
});

test.describe('pwa', () => {
  test('manifest, icons and offline lessons', async ({ page, context }) => {
    await seedSettings(page);
    const manifest = await (await page.request.get('/manifest.webmanifest')).json();
    expect(manifest.display).toBe('standalone');
    for (const icon of manifest.icons) expect((await page.request.get('/' + icon.src)).ok()).toBe(true);

    await page.goto('/#/learn');
    await page.waitForFunction(async () => !!(await navigator.serviceWorker.ready).active);
    await page.reload(); // now controlled by the service worker
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true);
    await page.goto('/#/lesson/l3-food');
    await expect(page.getByRole('heading', { name: 'Food & Drink' })).toBeVisible();
    await page.goto('/#/settings');
    await expect(page.getByText('Offline', { exact: true })).toBeVisible();
    await context.setOffline(false);
  });
});

test.describe('tests', () => {
  test('placement test: passing levels lets you skip ahead', async ({ page }) => {
    await seedSettings(page);
    await page.goto('/#/learn');
    await page.getByRole('link', { name: /Already know some Urdu/ }).click();
    await page.getByRole('button', { name: 'Start the placement test' }).click();
    // pass Level 1, then stop
    for (let i = 0; i < 12; i++) if (!(await answerCurrentExercise(page))) break;
    await expect(page.getByRole('heading', { name: 'Level 1 passed!' })).toBeVisible();
    await page.getByRole('button', { name: 'Stop here' }).click();
    await expect(page.getByRole('heading', { name: /^You placed at Level 1: / })).toBeVisible();
    await expect(page.getByText('How you did in each skill')).toBeVisible();
    await page.getByRole('button', { name: /Skip Level 1 and start/ }).click();
    await expect(page).toHaveURL(/#\/lesson\/p1/);
    const lessons = await page.evaluate(() => JSON.parse(localStorage.getItem('bolo-urdu:v1')!).lessons);
    expect(lessons.w1.testedOut).toBe(true);
    await page.goto('/#/progress');
    await expect(page.getByText('Level 1: Your first words').first()).toBeVisible();
  });

  test('unit test: wrong answers show up as things to practise', async ({ page }) => {
    // The test only asks about what has been taught: every lesson of the unit done, every word met.
    const wu1 = courseUnits().find((u) => u.id === 'wu1')!;
    const done = { completedOn: '2026-01-01', bestAccuracy: 1, times: 1 };
    const lessons = Object.fromEntries(wu1.lessons.map((l) => [l.id, done]));
    const cards = Object.fromEntries(wu1.lessons.flatMap((l) => l.phrases).map((p) => [p.id, metCard(p.id, '2026-01-01')]));
    await seedState(page, { lessons, cards });
    await page.goto('/#/test/unit/wu1');
    await page.getByRole('button', { name: 'Start the test' }).click();
    await expect(page.getByText('Test · question 1 of 10')).toBeVisible();
    // answer the first question wrongly, the rest correctly
    const wrong = await page.evaluate(() => {
      const el = document.querySelector('.session-body > :not(.teacher):not(.test-head)')!;
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'))!;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let f: any = (el as any)[key];
      while (!f.memoizedProps?.ex) f = f.return;
      const ex = f.memoizedProps.ex;
      return { i: (ex.answer + 1) % ex.options.length, kind: ex.kind };
    });
    await page.locator('.session-body .options button.option').nth(wrong.i).click();
    await page.getByRole('button', { name: 'Check' }).click();
    await expect(page.getByText("I'll bring it back in a moment.")).toHaveCount(0); // no second chances in tests
    await page.getByRole('button', { name: 'Continue' }).click();
    for (let i = 0; i < 12; i++) if (!(await answerCurrentExercise(page))) break;
    await expect(page.getByText('90%')).toBeVisible();
    await expect(page.getByText('Practise these')).toBeVisible();
    await expect(page.getByRole('link', { name: /Review what you missed/ })).toBeVisible();
  });
});

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexes, loadCourse } from '../src/content/loader';

const base = join(__dirname, '..', 'public', 'content');
const fsFetcher = async (p: string) => JSON.parse(readFileSync(join(base, p), 'utf8'));

describe('curriculum content', () => {
  it('loads and validates every content file with no issues', async () => {
    const { course, issues } = await loadCourse(fsFetcher);
    expect(issues).toEqual([]);
    expect(course.levels).toHaveLength(6);
    // Every level has at least one unit
    for (const lvl of course.levels) expect(course.units.some((u) => u.level === lvl.id)).toBe(true);
  });

  it('meets the curriculum size (≥6 units, 3 lessons each; 3–5 picture words, or 8+ sentences to build, or 8–15 phrases per lesson)', async () => {
    const { course } = await loadCourse(fsFetcher);
    expect(course.units.length).toBeGreaterThanOrEqual(6);
    for (const u of course.units) {
      expect(u.lessons.length).toBeGreaterThanOrEqual(3);
      for (const l of u.lessons) {
        if (l.kind === 'words') {
          // Word lessons: a few words at a time, each with a picture
          expect(l.phrases.length, l.id).toBeGreaterThanOrEqual(3);
          expect(l.phrases.length, l.id).toBeLessThanOrEqual(5);
          for (const p of l.phrases) expect(p.emoji, p.id).toBeTruthy();
          continue;
        }
        if (l.kind === 'build') {
          // Building Blocks: the new words of one pattern, the pattern, many sentences, a dialogue.
          // b13-b15 teach one small set of forms each (tha / thi / the), so three words is the floor.
          expect(l.phrases.length, l.id).toBeGreaterThanOrEqual(3);
          expect(l.builds!.length, l.id).toBeGreaterThanOrEqual(8);
          expect(l.pattern, l.id).toBeDefined();
          expect(l.dialogue?.lines.length, l.id).toBeGreaterThanOrEqual(3);
          continue;
        }
        // Situation lessons are taught four phrases at a sitting, with at most one tip per sitting
        expect(l.phrases.length, l.id).toBeGreaterThanOrEqual(8);
        expect(l.phrases.length, l.id).toBeLessThanOrEqual(15);
        expect(l.tips?.length ?? 0, l.id).toBeLessThanOrEqual(Math.ceil(l.phrases.length / 4));
      }
    }
  });

  it('contains the "Introducing Yourself" lesson with its core phrases and exercise types', async () => {
    const { course } = await loadCourse(fsFetcher);
    const idx = buildIndexes(course);
    const lesson = idx.lessons.find((l) => l.title === 'Introducing Yourself');
    expect(lesson).toBeDefined();
    const romans = lesson!.phrases.map((p) => p.roman);
    for (const r of [
      'Suniye',
      'Ji, boliye',
      'Aap ka naam kya hai?',
      'Mera naam {name} hai.',
      'Aap kaise hain?',
      'Main theek hoon.',
      'Aap sunayein?',
      'Aap se mil kar khushi hui.',
    ])
      expect(romans).toContain(r);
    const types = new Set(lesson!.exercises!.map((e) => e.type));
    for (const t of ['complete', 'order', 'spokenQA', 'readAloud']) expect(types.has(t as never)).toBe(true);
    expect(lesson!.roleplayId).toBeDefined();
  });

  it('has at least 15 conversation scenarios and pronunciation drills', async () => {
    const { course } = await loadCourse(fsFetcher);
    expect(course.conversations.length).toBeGreaterThanOrEqual(15);
    expect(course.pronunciation.length).toBeGreaterThanOrEqual(8);
    expect(course.speaking.questions.length).toBeGreaterThanOrEqual(10);
    expect(course.speaking.passages.length).toBeGreaterThanOrEqual(6);
  });

  it('reports invalid content instead of crashing', async () => {
    const bad = async (p: string) => {
      if (p === 'units/u1-greetings.json')
        return { id: 'u1', level: 1, title: 'x', lessons: [{ id: 'l', title: 't', objective: 'o', phrases: [{ id: 'p', en: 'x', roman: 'abc', urdu: 'not urdu' }] }] };
      return fsFetcher(p);
    };
    const { issues } = await loadCourse(bad);
    expect(issues.some((i) => i.includes('urdu must contain Urdu script'))).toBe(true);
  });
});

describe('characters, story and guidebooks', () => {
  it('every unit has a host and guidebook, every conversation partner is a real character', async () => {
    const { course } = await loadCourse(fsFetcher);
    const ids = new Set(course.characters.map((c) => c.id));
    expect(ids.has('leni')).toBe(true);
    expect(course.story?.title).toBeTruthy();
    const idx = buildIndexes(course);
    for (const u of course.units) {
      expect(ids.has(u.host!), u.id).toBe(true);
      expect(u.guide!.length, u.id).toBeGreaterThanOrEqual(3);
      for (const g of u.guide!) for (const ex of g.examples) expect(idx.phraseById.has(ex), `${u.id}: ${ex}`).toBe(true);
      for (const l of u.lessons) if (l.dialogue) expect(ids.has(l.dialogue.partner.character!), l.id).toBe(true);
    }
    for (const c of course.conversations) expect(ids.has(c.partner.character!), c.id).toBe(true);
  });

  it('lesson tips are taught inside the lesson', async () => {
    const { course } = await loadCourse(fsFetcher);
    const idx = buildIndexes(course);
    const { buildLessonExercises } = await import('../src/lib/exercises');
    const l = idx.lessonById.get('l1-intro')!;
    const tips = buildLessonExercises(l, course, idx, { gender: 'masculine', name: 'Ali', seed: 1 }).filter((e) => e.kind === 'tip');
    expect(tips.length).toBe(l.tips!.length);
  });
});

describe('everyday words (w30-w47, units wu8-wu12)', () => {
  const range = (prefix: string, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${from + i}`);
  const NEW_LESSONS = range('w', 30, 47);

  it('keeps every earlier lesson id', async () => {
    const idx = buildIndexes((await loadCourse(fsFetcher)).course);
    for (const id of [...range('w', 1, 29), ...range('p', 1, 4)]) expect(idx.lessonById.has(id), id).toBe(true);
  });

  it('adds w30-w47 as word lessons of 4-5 picture words each', async () => {
    const idx = buildIndexes((await loadCourse(fsFetcher)).course);
    for (const id of NEW_LESSONS) {
      const l = idx.lessonById.get(id);
      expect(l, id).toBeDefined();
      expect(l!.kind, id).toBe('words');
      expect(l!.phrases.length, id).toBeGreaterThanOrEqual(4);
      expect(l!.phrases.length, id).toBeLessThanOrEqual(5);
      for (const p of l!.phrases) {
        expect(p.kind, p.id).toBe('word');
        expect(p.emoji, p.id).toBeTruthy();
        expect(p.id, p.roman).toBe(`v-${p.roman.toLowerCase().replace(/\s+/g, '')}`);
      }
    }
  });

  it('has 56 word lessons, all before the first sentence lesson b1', async () => {
    const idx = buildIndexes((await loadCourse(fsFetcher)).course);
    const words = idx.lessons.filter((l) => l.kind === 'words');
    expect(words).toHaveLength(56);
    const b1 = idx.lessons.findIndex((l) => l.id === 'b1');
    expect(b1).toBeGreaterThan(0);
    for (const l of words) expect(idx.lessons.indexOf(l), l.id).toBeLessThan(b1);
  });

  it('puts the new lessons and units where the plan says', async () => {
    const { course } = await loadCourse(fsFetcher);
    const ids = (unitId: string) => course.units.find((u) => u.id === unitId)!.lessons.map((l) => l.id);
    expect(ids('wu2').at(-1)).toBe('w30');
    expect(ids('wu3')).toEqual(['w7', 'w8', 'w27', 'w31', 'w9']);
    expect(ids('wu4').at(-1)).toBe('w32');
    const plan: [string, number, string, string[]][] = [
      ['wu8', 1, 'khala', ['w33', 'w34', 'w35']],
      ['wu9', 1, 'zara', ['w36', 'w37', 'w38']],
      ['wu10', 2, 'bilal', ['w39', 'w40', 'w41']],
      ['wu11', 2, 'dada', ['w42', 'w43', 'w44']],
      ['wu12', 2, 'hamza', ['w45', 'w46', 'w47']],
    ];
    for (const [id, level, host, lessons] of plan) {
      const u = course.units.find((x) => x.id === id);
      expect(u, id).toBeDefined();
      expect(u!.level, id).toBe(level);
      expect(u!.host, id).toBe(host);
      expect(ids(id), id).toEqual(lessons);
      expect(u!.story?.trim(), id).toBeTruthy();
      expect(u!.description.trim(), id).toBeTruthy();
      // the guide's examples come from this unit
      const own = new Set(u!.lessons.flatMap((l) => l.phrases.map((p) => p.id)));
      for (const g of u!.guide!) for (const ex of g.examples) expect(own.has(ex), `${id}: ${ex}`).toBe(true);
    }
    expect(course.units.map((u) => u.id)).toEqual([
      'wu1', 'wu2', 'wu3', 'wu4', 'wu8', 'wu9', 'wp1', 'wu5', 'wu6', 'wu7', 'wu10', 'wu11', 'wu12',
      'bb1', 'bb2', 'bb3', 'u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8',
    ]);
  });

  it('puts the lessons added for the whole-course proof where the plan says', async () => {
    const { course } = await loadCourse(fsFetcher);
    const idx = buildIndexes(course);
    const ids = (unitId: string) => course.units.find((u) => u.id === unitId)!.lessons.map((l) => l.id);
    expect(ids('wp1')).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(ids('wu6')).toEqual(['w16', 'w17', 'w29', 'w18', 'w19', 'w48', 'w20']);
    expect(ids('wu7')).toEqual(['w21', 'w49', 'w22', 'w50', 'w23', 'w24', 'w51', 'w25']);
    expect(ids('bb3')).toEqual(['b9', 'b10', 'b11', 'b13', 'b12', 'b14', 'b15']);
    expect(ids('u2')).toEqual(['l2-numbers', 'l2-questions', 'l2-people', 'l2-tum']);
    expect(ids('u3')).toEqual(['l3-family', 'l3-about-you', 'l3-food', 'l3-shopping']);
    expect(ids('u4')).toEqual(['l4-directions', 'l4-time', 'l4-days', 'l4-routine']);
    expect(idx.lessons).toHaveLength(98);
    for (const id of ['p5', 'w48', 'w49', 'w50', 'w51']) {
      const l = idx.lessonById.get(id)!;
      expect(l.kind, id).toBe('words');
      expect(l.phrases.length, id).toBeGreaterThanOrEqual(4);
      expect(l.phrases.length, id).toBeLessThanOrEqual(5);
      for (const p of l.phrases) {
        expect(p.emoji, p.id).toBeTruthy();
        expect(p.id, p.id).toMatch(/^v-[a-z-]+$/);
      }
      // 1-2 exchanges, numbered x-<lesson>-<n>
      expect(l.exercises!.map((e) => e.id), id).toEqual(l.exercises!.length === 1 ? [`x-${id}-1`] : [`x-${id}-1`, `x-${id}-2`]);
    }
    for (const id of ['b13', 'b14', 'b15']) {
      const l = idx.lessonById.get(id)!;
      expect(l.kind, id).toBe('build');
      expect(l.builds!.length, id).toBeGreaterThanOrEqual(8);
      expect(l.builds!.map((b) => b.id), id).toEqual(l.builds!.map((_, i) => `s-${id}-${i + 1}`));
      expect(l.pattern!.frame.roman, id).toContain('___');
      expect(l.dialogue!.lines.some((d) => d.who === 'you'), id).toBe(true);
    }
    for (const id of ['l2-tum', 'l3-about-you', 'l4-days']) {
      const l = idx.lessonById.get(id)!;
      expect(l.kind, id).toBeUndefined();
      expect(l.phrases.length, id).toBeGreaterThanOrEqual(8);
      expect(l.dialogue!.lines.length, id).toBeGreaterThanOrEqual(5);
      expect(l.exercises!.length, id).toBeGreaterThanOrEqual(3);
      expect(l.tips!.length, id).toBeGreaterThanOrEqual(1);
    }
  });

  it('numbers the chapters 1, 2, 3 ... in course order', async () => {
    const { course } = await loadCourse(fsFetcher);
    course.units.forEach((u, i) => expect(u.chapter, u.id).toMatch(new RegExp(`^Chapter ${i + 1} · \\S`)));
  });
});

describe('Words-first path', () => {
  it('teaches every word lesson first, then Building Blocks sentences that only use words already taught (or explained in a note)', async () => {
    const { course } = await loadCourse(fsFetcher);
    const idx = buildIndexes(course);
    expect(idx.lessons[0].id).toBe('w1');
    // all word lessons come before any sentence lesson, and the first sentence lesson is b1
    const firstSentence = idx.lessons.findIndex((l) => l.kind !== 'words');
    expect(idx.lessons.slice(firstSentence).some((l) => l.kind === 'words')).toBe(false);
    expect(firstSentence).toBeGreaterThanOrEqual(20);
    expect(idx.lessons[firstSentence].id).toBe('b1');
    // A word is taught when it is in the phrases of this lesson or an earlier one (its feminine
    // form included). Sentences to build use nothing else: only names and "please" are extra.
    const { romanWords } = await import('../src/lib/text');
    const words = (r: string) => romanWords(r).filter((w) => !w.startsWith('{')).map((w) => w.toLowerCase());
    const known = new Set<string>();
    const extra = new Set(['ali', 'bilal', 'zara', 'please']);
    let checked = 0;
    for (const l of idx.lessons) {
      for (const p of l.phrases)
        for (const r of [p.roman, p.genderVariants?.masculine.roman, p.genderVariants?.feminine.roman]) if (r) for (const w of words(r)) known.add(w);
      if (l.kind !== 'build') continue;
      for (const b of l.builds!)
        for (const r of [b.roman, b.genderVariants?.feminine.roman]) {
          if (!r) continue;
          checked++;
          expect(words(r).filter((w) => !known.has(w) && !extra.has(w)), `${l.id}: ${r}`).toEqual([]);
        }
    }
    expect(checked).toBeGreaterThan(150);
  });
});

describe('nothing a learner has already met is renamed or removed', () => {
  // Every lesson at commit 3ed7e50 with the ids of its phrases and sentences. Saved progress is
  // keyed by these ids, so each one must still exist, in the same lesson.
  const AT_3ED7E50: Record<string, string> = {
  'w1': 'v-shukriya v-haan v-nahi v-suniye',
  'w2': 'v-ji v-theek v-acha v-khudahafiz',
  'w3': 'v-main v-aap v-yeh v-woh',
  'w26': 'v-theek-hai v-koi-baat-nahi v-bas v-zaroor',
  'w4': 'v-paani v-chai v-doodh v-lassi',
  'w5': 'v-khaana v-roti v-chawal v-aam',
  'w6': 'v-garam v-thanda v-meetha v-mazedaar',
  'w30': 'v-seb v-kela v-angoor v-tarbooz',
  'w7': 'v-ammi v-abbu v-bhai v-behen',
  'w8': 'v-dost v-bachcha v-aadmi v-aurat',
  'w27': 'v-uncle v-aunty v-baji v-beta',
  'w31': 'v-dada v-dadi v-nana v-nani',
  'w9': 'v-mera v-aapka v-naam v-ghar',
  'w10': 'v-ek v-do v-teen v-chaar v-paanch',
  'w11': 'v-chhe v-saat v-aath v-nau v-das',
  'w12': 'v-sau v-rupay v-sasta v-mehenga',
  'w32': 'v-paise v-bill v-cash v-card',
  'w33': 'v-naashta v-anda v-paratha v-doubleroti',
  'w34': 'v-daal v-sabzi v-chicken v-gosht v-biryani',
  'w35': 'v-namak v-cheeni v-mirch v-kam v-zyada',
  'w36': 'v-billi v-kutta v-chiriya v-machhli',
  'w37': 'v-gaaye v-bakri v-murghi v-ghora',
  'w38': 'v-phool v-darakht v-ghaas v-pahaar',
  'p1': 'v-garamchai v-thandapaani v-meethaaam v-mazedaarkhaana',
  'p2': 'v-meraghar v-meradost v-aapkanaam v-meribehen',
  'p3': 'v-dochai v-ekroti v-teenaam v-dasrupay v-paanchsau',
  'p4': 'v-bohat v-bohatacha v-bohatshukriya v-jihaan v-jinahi',
  'w13': 'v-khush v-pareshan v-beemar v-naraz',
  'w14': 'v-kya v-kaun v-kahan v-kab',
  'w15': 'v-kaise v-kyun v-kitna v-aur',
  'w28': 'v-kuch v-sab v-ab v-phir',
  'w16': 'v-hoon v-hai v-hain v-bhi',
  'w17': 'v-mujhe v-chahiye v-pasand v-nahiwala',
  'w29': 'v-ya v-lekin v-sirf v-saath',
  'w18': 'v-kha v-pee v-ja v-aa',
  'w19': 'v-kar v-dekh v-bol v-seekh',
  'w20': 'v-dukaan v-bazaar v-masjid v-daftar',
  'w21': 'v-aaj v-kal v-abhi v-subah v-raat',
  'w22': 'v-bara v-chhota v-naya v-purana v-bura',
  'w23': 'v-laal v-neela v-hara v-peela v-safed',
  'w24': 'v-gaari v-sarak v-seedha v-daayen v-baayen',
  'w25': 'v-kamra v-darwaza v-kursi v-kitaab v-phone',
  'w39': 'v-kitchen v-washroom v-andar v-bahar',
  'w40': 'v-pankha v-khirki v-chaabi v-taala v-almaari',
  'w41': 'v-light v-bijli v-ac v-tv v-charger',
  'w42': 'v-sir v-aankh v-kaan v-haath v-pair',
  'w43': 'v-dard v-bukhaar v-khaansi v-zukaam',
  'w44': 'v-doctor v-dawai v-hospital v-aaraam',
  'w45': 'v-mausam v-garmi v-sardi v-barish v-dhoop',
  'w46': 'v-rickshaw v-bus v-bike v-train v-kiraya',
  'w47': 'v-school v-bank v-hotel v-park v-petrolpump',
  'b1': 'w-main w-hoon w-theek w-khush w-pareshan w-bohat w-bhi w-shukriya s-b1-1 s-b1-2 s-b1-3 s-b1-4 s-b1-5 s-b1-6 s-b1-7 s-b1-8 s-b1-9',
  'b2': 'w-aap w-hain w-kaise w-kya w-nahi w-haan w-ji s-b2-1 s-b2-2 s-b2-3 s-b2-4 s-b2-5 s-b2-6 s-b2-7 s-b2-8 s-b2-9',
  'b3': 'w-yeh w-hai w-mera w-meri w-naam w-dost w-ghar w-bhai w-behen w-ka s-b3-1 s-b3-2 s-b3-3 s-b3-4 s-b3-5 s-b3-6 s-b3-7 s-b3-8 s-b3-9',
  'b4': 'w-mujhe w-chahiye w-paani w-chai w-khaana w-thora w-aur w-ko s-b4-1 s-b4-2 s-b4-3 s-b4-4 s-b4-5 s-b4-6 s-b4-7 s-b4-8 s-b4-9',
  'b5': 'w-pasand w-biryani w-aam w-mithai w-pakistan w-urdu s-b5-1 s-b5-2 s-b5-3 s-b5-4 s-b5-5 s-b5-6 s-b5-7 s-b5-8 s-b5-9',
  'b6': 'w-kahan w-yahan w-wahan w-dukaan w-masjid w-washroom w-bazaar s-b6-1 s-b6-2 s-b6-3 s-b6-4 s-b6-5 s-b6-6 s-b6-7 s-b6-8 s-b6-9',
  'b7': 'w-se w-mein w-rehta w-rehti w-lahore w-london w-karachi s-b7-1 s-b7-2 s-b7-3 s-b7-4 s-b7-5 s-b7-6 s-b7-7 s-b7-8',
  'b8': 'w-kitne w-ek w-do w-teen w-paanch w-das w-sau w-rupay w-mehenga s-b8-1 s-b8-2 s-b8-3 s-b8-4 s-b8-5 s-b8-6 s-b8-7 s-b8-8 s-b8-9',
  'b9': 'w-kar w-raha w-rahi w-rahe w-kaam w-seekh w-kha w-pee s-b9-1 s-b9-2 s-b9-3 s-b9-4 s-b9-5 s-b9-6 s-b9-7 s-b9-8',
  'b10': 'w-boliye w-aahista w-dobara w-madad w-sakte w-samajh w-aati s-b10-1 s-b10-2 s-b10-3 s-b10-4 s-b10-5 s-b10-6 s-b10-7 s-b10-8',
  'b11': 'w-kal w-gaya w-gayi w-gaye w-maine w-khaya w-piya w-dekha s-b11-1 s-b11-2 s-b11-3 s-b11-4 s-b11-5 s-b11-6 s-b11-7 s-b11-8 s-b11-9',
  'b12': 'w-hum w-aaunga w-jaunga w-milenge w-phir w-inshallah w-khudahafiz s-b12-1 s-b12-2 s-b12-3 s-b12-4 s-b12-5 s-b12-6 s-b12-7 s-b12-8 s-b12-9',
  'l1-intro': 'p-suniye p-ji-boliye p-naam-kya p-mera-naam p-kaise-hain p-theek-hoon p-aap-sunayein p-mil-kar-khushi p-main-bhi-theek p-ji-haan',
  'l1-greetings': 'p-khuda-hafiz p-allah-hafiz p-phir-milenge p-shukriya p-bohat-shukriya p-koi-baat-nahi p-maaf-kijiye p-theek-hai p-sab-khairiyat p-alhamdulillah',
  'l1-survival': 'p-samajh-nahi p-aahista p-dobara p-thori-urdu p-english-bolte p-matlab p-urdu-mein p-paani-chahiye p-kitne-ka p-haan p-nahi',
  'l2-numbers': 'p-ek p-do p-teen p-chaar p-paanch p-chhe p-saat p-aath p-nau p-das p-kitne',
  'l2-questions': 'p-kya p-kaun p-kahan p-kab p-kyun p-kaise p-kaun-sa p-kahan-se p-london-se p-yeh-kya',
  'l2-people': 'p-main p-aap p-tum p-hum p-yeh p-woh p-dost p-larka p-larki p-mera-dost p-hum-dost',
  'l3-family': 'p-ammi p-abbu p-bhai p-behen p-beta p-beti p-dada p-nani p-khala p-chacha p-do-bhai p-behen-bhai',
  'l3-food': 'p-khaana p-paani p-chai p-roti p-chawal p-daal p-chai-pasand p-bhook p-pyaas p-mazay-ka p-bas-shukriya p-thora-aur',
  'l3-shopping': 'p-qeemat p-mehenga p-sasta p-kam-karein p-yeh-chahiye p-aur-kuch p-bas-itna p-rupay p-sau p-hazaar p-dukaan p-card',
  'l4-directions': 'p-masjid-kahan p-washroom p-seedha p-daayen p-baayen p-seedha-jaayen p-daayen-murein p-baayen-murein p-qareeb p-door p-door-hai p-yahan',
  'l4-time': 'p-kitne-baje p-do-baje p-aaj p-kal p-subah p-dopahar p-shaam p-raat p-hafta p-abhi p-baad-mein p-kab-milenge',
  'l4-routine': 'p-jaldi-uthta p-kaam-par p-cricket p-pasand-nahi p-kya-pasand p-thak-gaya p-neend p-roz p-kabhi-kabhi p-hamesha',
  'l5-present': 'p-urdu-seekh p-chai-pee-raha p-woh-kaam p-hum-kha-rahe p-roz-chai p-kya-kar-rahe p-kuch-nahi p-rehta-hoon p-kahan-rehte',
  'l5-past-future': 'p-bazaar-gaya p-maine-khaya p-maine-chai p-kal-aaunga p-shaam-milenge p-kab-aayenge p-nahi-pata p-bhool-gaya p-kya-hua',
  'l5-requests': 'p-nahi-ja-sakta p-madad p-zara-dikhayein p-darwaza p-nahi-chahiye p-andar-aa p-zaroor p-ek-minute p-fikr-na p-mat-karo',
  'l6-plans': 'p-kal-plan p-chalo-chai p-ghar-aaiye p-zaroor-aaunga p-weekend-free p-der-ho p-koi-masla-nahi p-phir-kabhi p-kitne-baje-milein p-intezaar',
  'l6-feelings': 'p-khush p-pareshan p-dukh-hua p-khayal-mein p-lagta-hai p-theek-keh p-mutafiq p-kamaal p-bohat-acha p-gussa p-mubarak',
  'l6-casual': 'p-yaar p-acha p-sach-mein p-chalo p-bas p-kya-haal p-sab-theek p-mazaa-aa-gaya p-inshallah p-mashallah p-kya-scene',
  'l7-travel': 'p-airport-jaana p-kiraya p-rok-dein p-ticket-kahan p-train-kab p-samaan-kho p-hotel-door p-raasta-bata p-raasta-nahi-pata p-jaldi',
  'l7-phone-work': 'p-kaun-bol p-main-bol-raha p-awaaz-nahi p-baad-call p-ahmed-se-baat p-meeting-mein p-kaam-khatam p-chutti p-meeting-kab p-pohanch-jaunga',
  'l7-problems': 'p-masla-hai p-kaam-nahi-kar-raha p-matlab-nahi-tha p-aap-ka-matlab p-samjha-nahi p-galti p-maazrat p-doctor p-tabiyat p-madad-help p-likh-sakte',
  'l8-idioms': 'p-dil-khush p-naak-mein-dam p-aankhon-ka-tara p-hawai-qilay p-ek-anaar p-der-aayad p-oont-zeera p-jitne-munh p-sir-mat-khao p-ghar-ki-murghi',
  'l8-story': 'p-pehle p-phir p-uske-baad p-achanak p-is-liye p-lekin p-kyunke p-aakhir-mein p-pata-hai-kya-hua p-ek-dafa p-mazay-ki-baat',
  'l8-nuance': 'p-baat-yeh-hai p-ek-taraf p-shayad p-yaqeen-nahi p-bilkul p-kisi-had-tak p-baat-theek-lekin p-tajurba p-sochna-parega p-seedhi-baat',
  };
  const CONVERSATIONS = 'c-first-meeting c-relatives c-speak-slowly c-restaurant c-shopping c-directions c-visit-home c-weekend c-friends c-phone c-misunderstanding c-story';
  const QUESTIONS = 'q-naam q-kaise-hain q-khairiyat q-english q-kahan-se q-siblings q-pasand q-time q-kya-kar-rahe q-kal-kya-kiya q-weekend q-opinion q-kahan-jaana q-kya-masla';
  const PASSAGES = 'r-first-meeting r-goodbye r-my-day r-family r-learning r-bazaar r-phone r-story';
  const THEMES = 'd-greetings d-survival d-food d-shopping d-getting-around d-feelings d-social';

  it('keeps every lesson id and every phrase id from 3ed7e50, each phrase in its own lesson', async () => {
    const { course } = await loadCourse(fsFetcher);
    const idx = buildIndexes(course);
    expect(Object.keys(AT_3ED7E50)).toHaveLength(87);
    let phrases = 0;
    const gone: string[] = [];
    for (const [lessonId, list] of Object.entries(AT_3ED7E50)) {
      const l = idx.lessonById.get(lessonId);
      if (!l) {
        gone.push(`lesson ${lessonId}`);
        continue;
      }
      const now = new Set([...l.phrases, ...(l.builds ?? [])].map((p) => p.id));
      for (const id of list.split(' ')) {
        phrases++;
        if (!now.has(id)) gone.push(`${id} (was in ${lessonId})`);
      }
    }
    expect(gone).toEqual([]);
    expect(phrases).toBe(673);
  });

  it('keeps every lesson in its unit, in the same order as before (new lessons only slot in between)', async () => {
    const { course } = await loadCourse(fsFetcher);
    const before = Object.keys(AT_3ED7E50);
    const now = course.units.flatMap((u) => u.lessons.map((l) => l.id)).filter((id) => id in AT_3ED7E50);
    expect(now).toEqual(before);
  });

  it('keeps every conversation, speaking question, reading passage and daily theme', async () => {
    const { course } = await loadCourse(fsFetcher);
    const has = (list: { id: string }[], ids: string) => ids.split(' ').filter((id) => !list.some((x) => x.id === id));
    expect(has(course.conversations, CONVERSATIONS)).toEqual([]);
    expect(has(course.speaking.questions, QUESTIONS)).toEqual([]);
    expect(has(course.speaking.passages, PASSAGES)).toEqual([]);
    expect(has(course.speaking.dailyThemes, THEMES)).toEqual([]);
  });

  it('phrase ids and exercise ids are unique across the course', async () => {
    const { course } = await loadCourse(fsFetcher);
    const seen = new Set<string>();
    const dupes: string[] = [];
    for (const u of course.units)
      for (const l of u.lessons)
        for (const x of [...l.phrases, ...(l.builds ?? []), ...(l.exercises ?? [])]) {
          if (seen.has(x.id)) dupes.push(x.id);
          seen.add(x.id);
        }
    expect(dupes).toEqual([]);
  });
});

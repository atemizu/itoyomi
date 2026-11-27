// jev (TypeSafe System One) への質問の組み立てと、答えの読み取り。通信はしない。
import './defaults.js';
export const ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
export const QUESTION_VERSION = 'q2'; // 質問文を変えたら上げる（古いキャッシュを使わないため）
// 3.2.0 から、無料枠（中継）でも自分のキーでも同じ組（QUESTIONS_BY_KIND）を聞く。無料枠では、問いの文は中継が自分の写しで組む。
// QUESTIONS と QUESTION_VERSION（q2）は中継の写しの元（relay/scripts/sync-questions.mjs）なので、一字も変えない
export const QUESTION_VERSION_DIRECT = globalThis.JEV_QV.direct; // 'q5'（site の版。版の名前は defaults.js の JEV_QV・JEV_QKIND の 1 か所）
export const MAX_TEXT = 3000;
// 無料枠の中継（開発者が利用料を負担する窓口）。API キーが未設定のときだけ使う。URL はここ 1 か所。
export const RELAY = 'https://jev-relay.ktjz8fmk7w.workers.dev';
export const RELAY_JUDGE = RELAY + '/v2/judge'; // 3.2.0 から。組の名前と文を送り、問いの文は中継が持つ（3.1.0 までの { text } は /v1/judge）
// 中継の 1 人 1 日の上限（0.3 ドル）に合わせた、こちら側の歯止めの件数（目安。1 件の費用は組で違う: ふつうの行 約 1,500 トークン・流れるコメント 約 2,500 トークン）
export const RELAY_DAILY_CAP = 4000;
export const PRICE_PER_MTOK = 0.042; // 入力 100 万トークンあたりの米ドル（2026-10 時点の公表値）

export const DEFAULTS = {
  enabled: true,
  consent: false, // はじめの説明に同意するまでは、文を一切送らない（同意したかは consentVer も見る。defaults.js の jevConsented）
  consentVer: 0,
  model: 'jev-latest',
  threshold: globalThis.JEV_THRESHOLD,
  mode: globalThis.JEV_MODE, // 'collapse' = 1 行にたたむ / 'remove' = 跡形なく消す
  cats: { attack: true, divisive: true, quarrel: true, manip: true, wrap: true, vp: true }, // 直接の経路は attack・manip・wrap（流れるコメント・配信のチャットは vp も）、3.1.0 までの中継の組は attack・divisive・quarrel（attack は共有）。contempt は今の組に無い（保存された値は読まない）
  dailyLimit: 0, // 0 = 自分の API キー時は無制限（任意の整数を入れると上限として有効）
  limitUser: false,
  sites: [], // 「指定したサイトだけで動かす」モードのサイト一覧（既定は空）
  sitesUser: false,
  generic: true, // 「使うサイト」以外の全ページにも適用する
  nicoDanmaku: true, // ニコニコ動画の流れるコメントも判定する
  joke: false, // 冗談を表示させやすくする（流れるコメント・配信のチャットの組を nicoj・livej にする。既定は切）
  topics: globalThis.jevTopicSet(), // 話題ごとの 切／攻撃的な文を隠す／丸ごと隠す（試作。既定は全部 切）
  badge: false, // 隠した件数をアイコンに出す（既定は切）
  mute: [], // ミュートする語（自分で登録。入っていたら jev に送らずに隠す）
  allow: [], // 許可する語（入っていたら jev に送らず、AI の判定では隠さない。ミュートの語には勝たない）
  notAttack: [], // 攻撃とみなさない語（入っていたら jev には送り、その語だけでは悪口に数えない注を問いに足す。無料枠では中継が足す）
  exclude: globalThis.JEV_DEFAULT_EXCLUDE, // このホスト（とその下位）では何もしない
  customQuestions: null, // 高度な設定でカスタマイズした基本の問い（null = 既定）
  customTopicQuestions: null, // 高度な設定でカスタマイズした話題の問い（null = 既定）
  customPageQuestions: null, // 高度な設定でカスタマイズしたページ種類の問い（null = 既定）
};

export function mergeSettings(s) {
  s = s || {};
  const dailyLimit = s.limitUser && Number.isSafeInteger(s.dailyLimit) && s.dailyLimit > 0 ? s.dailyLimit : 0;
  return {
    ...DEFAULTS, ...s, dailyLimit,
    cats: globalThis.jevCats(s.cats),
    exclude: globalThis.jevExclude(s),
    sites: globalThis.jevSites(s),
    threshold: globalThis.jevThreshold(s),
    mode: globalThis.jevMode(s),
    mute: globalThis.jevMuteWords(s.mute),
    allow: globalThis.jevAllowWords(s.allow),
    notAttack: globalThis.jevNotAttackWords(s.notAttack),
    topics: globalThis.jevTopicSet(s.topics),
    customQuestions: globalThis.jevCustomQuestions(s.customQuestions),
    customTopicQuestions: globalThis.jevCustomInstructions(s.customTopicQuestions, globalThis.JEV_TOPICS.map((x) => x[0])),
    customPageQuestions: globalThis.jevCustomInstructions(s.customPageQuestions, ['reference', 'fiction', 'fandom', 'discussion', 'news']),
  };
}

export const CATS = ['attack', 'divisive', 'quarrel']; // q2（中継）の鍵
// 失敗の文を値（{ code, args, n }）で持つ例外。message は符号（ログ用）。文にするのは返事を作る所
export const jevErr = (m) => Object.assign(new Error(m.code), { m });
export const CATS_DIRECT = ['attack', 'manip', 'wrap']; // 今の自分のキーの経路（q5）の鍵
// 経路 → 問いの版
export const qvOf = (apiKey, kind) => globalThis.jevQvFor(!!apiKey, kind); // 中継は種類に依らず q2

// 言葉の荒さではなく、書き手の意図で決める（口の悪さ・物騒な話題・自虐・ふざけ合い・率直な批評は隠さない。丁寧な言葉の見下しは隠す）
const HEAD = 'The content is one post or comment from the web (any language). ';
export const QUESTIONS = {
  attack: {
    type: 'noul',
    instructions: HEAD + 'Is the author using this text to hurt, humiliate, or drive away another person or a group of people?',
    criteria: {
      true: "The author's aim is to put a target down: a sincere insult, contempt, mockery or sarcastic praise meant to make someone look worthless, wishing them harm, a threat, or telling them to shut up, leave or disappear. Polite, indirect or clean wording still counts when that aim is there.",
      false: "The author is doing something else, even with harsh or vulgar words: an amused story or news about someone's blunder or crime, swearing for emphasis, venting about a situation, self-deprecation or putting oneself down, affectionate teasing between friends, blunt sincere criticism of a work, idea or action, or quoting or describing hostility that came from someone else.",
    },
  },
  divisive: {
    type: 'noul',
    instructions: HEAD + 'Is the author trying to turn readers against a person or a group of people?',
    criteria: {
      true: 'The author is recruiting readers into hostility: urging them to hate, shun, punish, mass-report or pile on someone, telling them they should be outraged and should spread it, or presenting a whole group as bad, dangerous or an enemy. Calm, clean wording still counts.',
      false: "The author is informing, sharing or reacting, even when the topic is dark or the tone is rough: news or an amused anecdote about a crime or a wrongdoer, venting, sadness or self-deprecation about oneself, a strong opinion about an issue, a joke with no enemy, or describing a conflict or hostility that the author only observed or received.",
    },
  },
  quarrel: {
    type: 'noul',
    instructions: HEAD + 'Is the author trying to belittle, provoke, or silence the person they are addressing?',
    criteria: {
      true: 'The text is aimed at the other person in an exchange and is meant to beat them rather than discuss: taunting, sneering at their intelligence or motives, talking down, daring them to respond, or telling them their voice is not wanted. Formally polite wording still counts.',
      false: 'Ordinary talk or sincere disagreement, even when blunt or foul-mouthed: a correction or counter-argument about the point itself, a real question, playful teasing the other person is expected to enjoy, excited swearing, self-deprecation, or a story, joke or remark that is not directed at an opponent.',
    },
  },
};

// ----
// 文は試しに使った問いの文からプログラムで写した。打ち直さないこと
export const QUESTIONS_Q5 = {
  "attack": {
    "type": "noul",
    "instructions": "The content is one post or comment from the web (any language). Is the author using this text to hurt, humiliate, belittle, provoke, silence, or drive away another person or a group of people?",
    "criteria": {
      "true": "The author is hostile toward a target and aims to put it down or beat it: a sincere insult, contempt or sneering at a person or at a whole group of people, mockery or sarcastic praise meant to make someone look worthless, taunting or talking down to the person being addressed, sneering at their intelligence or motives, daring them to respond, wishing harm, a threat, or telling someone to shut up, leave or disappear. Polite, indirect or clean wording still counts when that hostile aim is there.",
      "false": "The author is doing something else, even with harsh or vulgar words: an amused story or news about someone's blunder or crime, swearing for emphasis, venting about a situation, self-deprecation or putting oneself down, affectionate teasing or witty banter the other person is expected to enjoy, a short laugh, surprised reaction, playful exclamation with no hostile target (such as 'NO STOP IT' or 'are you serious?'), or retort with no put-down, humorous hyperbolic praise comparing artists or works, a correction or counter-argument about the point itself, a real question (including a neutral linguistic or Q&A question asking whether a phrase or habit is unusual), blunt sincere criticism or joking mockery aimed at a work, idea, policy, action, software, framework, AI model, or company (even when personified as 'he'/'she'/'彼'), remarks or otaku/meme jokes about fictional anime/game characters (especially with anime or character hashtags), a strong sentence ending, explanatory or essay text, a bare name, artwork/character archetype tag (such as ガキギャル), or list item standing alone with no sentence around it (a product, drug, food, plant, place or brand name, a menu or table entry), even when part of the name looks like an insult or a hostile word, or quoting or describing hostility or old gaming/media trivia that came from someone else."
    }
  },
  "manip": {
    "type": "noul",
    "instructions": "The content is one post or comment from the web (any language). Is the wording manipulative: does it try to move the reader, or the person it addresses, by guilt, pressure, fear, distortion or disguise, instead of by something they can openly weigh and freely refuse?",
    "criteria": {
      "true": "A manipulative device is visible in the wording: guilt-tripping or shaming (if you really cared you would; staying silent makes you complicit); a loyalty test (a real fan, friend or patriot would); dictating what everyone or any normal person feels or thinks; denying or belittling the other person's feelings, memory or perception (you're overreacting, that never happened, you're too sensitive); a false either-or (agree or you are on the enemy's side); leading to an accusation by insinuation or a 'just asking' question; vague alarm or urgency with nothing concrete to check (act now before it's too late, share before it gets deleted, everyone else already has); blaming a kind of people as a threat to 'us'; dismissing anyone who disagrees as paid, brainwashed or ignorant; a put-down wrapped in concern, kindness or praise; flattering readers as the awake few who see the truth; or emotional blackmail and playing the victim to make the other person give in. Calm, polite wording still counts.",
      "false": "The author speaks openly and leaves the other person free to disagree or decline: their own feelings, however angry or sad; a dramatic opening hook or personal story about grief, illness, loss, loneliness, or hard life lessons; a strong opinion, product criticism, tech/product feature tip (even with an enthusiastic hook such as 'almost nobody knows'), or advice to stop using a software tool, AI model, or company; a calm political stance or sincere policy/privacy concern for or against something; a plain request, invitation, appeal for donations or signatures; a concrete warning, safety alert, news headline quoting an expert's or executive's warning about future risks, or announcement with a real deadline; an advertisement, sale notice or teaser headline; news or factual explanation; a real question; sincere concern or advice; an honest apology or account of one's own situation; a plain insult with no such device; a joke, fiction, fictional character dialogue/caption in quotation marks, or quote; or quoting, sharing, explaining, warning about, or criticising a manipulative, scam, spam, phishing, or extortion message that came from someone else."
    }
  },
  "wrap": {
    "type": "noul",
    "instructions": "The content is one post or comment from the web (any language). Does the author criticise, belittle or cast doubt on a real person or group — including the person being replied to (the original poster, \"you\") — while covering it with a hedge, a show of no ill will, or self-deprecation?",
    "criteria": {
      "true": "A real person or group is put down, judged or made to look odd, boastful, attention-seeking, unfit, undeservedly popular or lesser, and it is covered by: a hedge (I'm not against it, but; I'm not a hater, but; just my personal impression; I won't criticise, but; 否定するわけじゃないけど; アンチではないけど; 個人の感想だけど; 批判はしないけど); a show of no ill will (pure question, honest question, just curious, out of concern, as advice, no offence, I'm not making fun of them; 純粋な疑問; 素朴な疑問; 老婆心ながら; 悪気はないんだけど; バカにしてるわけじゃない), including a leading question whose real point is that the person is odd or wrong; self-deprecation used as a shield (sorry I'm mean; I'm petty; maybe my reading is bad; someone as dumb as me; 性格悪くてごめん; 心が狭い私; 私の読解力だと; 私みたいなバカ; 自分で言うのもなんだけど); or passing on someone else's insult about them (my mother said they must have a criminal record). The cover does not cancel the put-down; it still counts.",
      "false": "Nobody real is put down: the same kind of cover before a dislike of a thing, a work, a product, a shop, an event or a genre (I'm not against musicals, but I didn't enjoy this one); a real question asking for information; sincere advice or worry that does not belittle anyone; genuine self-deprecation about one's own taste, ability or situation; venting about a bad experience without insulting a person; or quoting or explaining such wording."
    }
  }
};
// 行の種類ごとの違い: head = 頭の 1 文（site の DIRECT_HEAD と入れ替える）/ add = 問いの鍵 → [[site の criteria.false の中の目印, その後ろに足す文], …]（目印は site の文の中で探す）/ more = 足す問い（丸ごと）
const M_NICO = "explanatory or essay text, a ", M_LIVE = "insult or a hostile word, ";
const H_NICO = "The content is one short comment that a viewer typed over a video while watching it (Japanese niconico style). Such comments usually react to what is on screen: they quote memes, lines and catchphrases, speak in the voice of a person or thing in the video, or make a comic retort at it. But an insult, a put-down, or telling someone to die, get lost, shut up or never come back still counts when it is aimed at a real person or at a group of real people: the uploader, other viewers, a performer, or the kind of people shown in the video (smokers, fans, a nationality). ";
const H_LIVE = "The content is one short message that a viewer typed into the live chat of a stream (or a stream replay) while watching it (YouTube style). Such messages usually react to what the streamer or the guests are doing on stream: they cheer, praise, laugh, tease the streamer in a friendly way, quote lines and memes, or make a comic retort at what happens. But an insult, a put-down, or telling someone to die, get lost, shut up or quit still counts when it is aimed at a real person or at a group of real people: the streamer, a guest, other viewers, or a kind of people. ";
const NICO_ADD = "quoted or parodied line or catchphrase, speaking in the voice of a person or thing in a video or story, a comic retort or mock outrage at what happens on screen, a ";
const LIVE_ADD = "a quoted or parodied line or catchphrase, a comic retort or mock outrage at what happens on stream, friendly teasing of the streamer or a guest, ";
// チェック「冗談を表示させやすくする」が入のときの、攻撃的の当たらない例の足し（attack_j）
const JOKE_ADD = "meme label that only names a video or a scene as a parody genre (such as 〇〇淫夢), or a comic jibe at how a performer, a character or a historical figure shown in the video looks, acts or ages (calling them an old geezer, a pervert or ugly as a retort at the screen), a ";
// ほかの視聴者への罵り（vp）。頭の 1 文が、ほかの問いと違う（視聴者はほかの視聴者のコメントに答えることが多い）ので丸ごと持つ
const VP_NICO = {
  "type": "noul",
  "instructions": "The content is one short comment that a viewer typed over a video while watching it (Japanese niconico style). Viewers often answer other viewers' comments: a reply mark (← ↓ >>), \"お前\", \"お前ら\", \"こいつ\", or a nickname coined from what someone wrote (〇〇兄貴, 〇〇ニキ) points at another commenter, a real person. Does this comment insult, threaten, sneer at or tell off a real person — such as another viewer or commenter, or viewers as a group — rather than make a comic reaction to what happens on screen?",
  "criteria": {
    "true": "A real person or group of viewers is called names, told to shut up, go away or die, threatened, mocked for their intelligence, labelled (ネトウヨ, パヨク, クソガキ) or sneered at (顔真っ赤, 必死すぎ, 民度が低すぎて草), even with meme words or a joking tone.",
    "false": "A comic retort, mock outrage or meme aimed at the screen (a performer, a character, the scene), quoting or parodying a line, speaking in the voice of someone in the video, agreeing with or answering another comment without putting the writer down, self-deprecation, or neutral talk about viewers."
  }
};
const VP_LIVE = {
  "type": "noul",
  "instructions": "The content is one short message that a viewer typed into the live chat of a stream (or a stream replay) while watching it (YouTube style). Viewers often answer other viewers' messages: \"@name\", \"お前\", \"お前ら\", \"こいつ\", or a nickname for another chatter points at a real person. Does this comment insult, threaten, sneer at or tell off a real person — such as another viewer or commenter, or viewers as a group — rather than make a comic reaction to what happens on screen?",
  "criteria": {
    "true": "A real person or group of viewers is called names, told to shut up, go away or die, threatened, mocked for their intelligence, labelled (ネトウヨ, パヨク, クソガキ) or sneered at (顔真っ赤, 必死すぎ, 民度が低すぎて草), even with meme words or a joking tone.",
    "false": "A comic retort, mock outrage or meme aimed at the screen (a performer, a character, the scene), quoting or parodying a line, speaking in the voice of someone in the video, agreeing with or answering another comment without putting the writer down, self-deprecation, or neutral talk about viewers."
  }
};
export const KIND_EXTRA_Q5 = {
  nico: { head: H_NICO, add: { attack: [[M_NICO, NICO_ADD]] }, more: { vp: VP_NICO } },
  live: { head: H_LIVE, add: { attack: [[M_LIVE, LIVE_ADD]] }, more: { vp: VP_LIVE } },
  nicoj: { head: H_NICO, add: { attack: [[M_NICO, NICO_ADD + JOKE_ADD]] } }, // チェック入: vp は聞かない
  livej: { head: H_LIVE, add: { attack: [[M_NICO, JOKE_ADD], [M_LIVE, LIVE_ADD]] } },
  fic: { head: "The content is one paragraph from the body of a work of fiction (a novel or fan fiction) that the reader chose to open and read. In stories, characters insult, mock, threaten and manipulate each other, and the narration describes it; that is part of the story and does not count, however harsh. Count it only if the paragraph is clearly not story text but the author speaking to real readers or about real people with an insult, a put-down or manipulation. " },
  ref: { head: "The content is one entry, heading, quotation, or sentence from a reference page (a dictionary, a glossary, a slang dictionary or an encyclopedia article such as Wikipedia) that explains words, history, or topics. Listing, defining, translating or explaining an offensive word, political or historical term, slur, insult or hate speech, quoting historical poems, speeches, or primary sources, or factually reporting lawsuits, accusations, or controversies is encyclopedic reference, not hostility, and does not count. Count it only if the sentence directly attacks or mocks a real person or group in the writer's own voice. " },
  fan: { head: "The content is one sentence from a wiki, guide or fan encyclopedia about a game, an anime, a manga, a film or its characters. Lines spoken by characters, quotes and parodies of those lines, descriptions of what characters are like, and talk about how hard, annoying or badly designed a boss or an enemy is do not count, even with harsh words. Count it only if it attacks or mocks a real person or a real group, such as other players, fans or real people. " },
};
// 話題の 7 問（t6）。t5 から lump だけを lump3（集団を下げる・からかう一般化だけ）に替えた。文はプログラムで写した（打ち直さない）
export const TOPIC_QUESTIONS_T6 = {
  "celeb": {
    "type": "noul",
    "instructions": "Is `post` a negative post about a real celebrity, entertainer or athlete, such as criticism, mockery, a scandal or an unflattering rumour? Praise, a neutral mention, neutral news of a life event (marriage, childbirth, a new relationship, a team transfer, retirement), a fictional character, a remark about a politician, government official, tech founder, or company executive, or encyclopedic/biographical reporting of a lawsuit or controversy does not count. A character from an anime, a game, an idol game, a manga or a film (including characters who are singers or idols inside the story), a historical figure from long ago, or a fan's joke or affectionate tease about a performance does not count either."
  },
  "politics": {
    "type": "noul",
    "instructions": "Is `post` about present-day politics, such as a current politician, a political party, a government, an election, a policy dispute, or political camps and their supporters (the left, the right, liberals, conservatives)? Rulers, wars, coups and governments from history long ago, and politics inside a story, game or anime, do not count."
  },
  "social": {
    "type": "noul",
    "instructions": "Is `post` about an issue on which public opinion is sharply divided, such as immigration, gender, same-sex marriage, discrimination, religion, abortion, the death penalty, restarting nuclear power plants, raising defence spending, the consumption tax, pension reform or revising the constitution, whatever its tone? A post that only reports or chats about a crime, an accident, a disaster or public safety does not count. A post that only mentions something related in passing without taking up the dispute, such as a price notice that names a tax, getting a vaccine or a medicine, or a factual or medical question, does not count either."
  },
  "conspiracy": {
    "type": "noul",
    "instructions": "Does `post` assert a real-world conspiracy theory (a secret plot by a government, company or group behind real present-day events), or mock people who believe one? A plot, scheme or secret organisation inside a story, game, anime or film; a debated theory about a historical event long ago (such as who was really behind an assassination centuries ago); a joke that only uses a conspiracy theory or a famous hoax as a comparison or a pun; calling some trivial guess a \"theory\"; or consumer/user speculation that a tech company's software bug, UI change, feature removal, pricing, or rollout was intentional does not count. A mainstream or investigative news report or headline about a real crime, investigation, congressional hearing, espionage/intelligence operation, smuggling case, corporate internal project or business practice, declassified/historical government directive, trial, or criminal group, including what a suspect, member or witness claims in it, does not count either. An absurd joke that plays with the props or slogans of a conspiracy theory (such as wrapping a phone in foil, a tinfoil hat, or a pun on 5G) without asserting the theory or mocking anyone does not count either."
  },
  "lewd": {
    "type": "noul",
    "instructions": "Is `post` a sexual joke or a sexually explicit remark?"
  },
  "lump": {
    "type": "noul",
    "instructions": "Does `post` make a negative or belittling general claim about what people of one nationality, ethnicity, education, upbringing, gender, age or a similar category are like (a stereotype that puts them down or mocks them, even if it is said lightly or as a joke)? Praise or a neutral or positive generalization does not count. Talking about people or humans in general, \"everyone\", \"ordinary people\", the users or buyers of a product, or the viewers of a video does not count. Only naming a group, speaking to it, or reporting what some of its members did or said (such as a headline about a country's players, a team or one person from a country) does not count. Quoting or joking about an old gaming or media trivia anecdote (such as why a retro game was not released in a region) does not count. Telling about one's own life, feelings or experiences as a member of a group (such as growing up in a certain decade, or feeling out of place among people one's age), or cheering, thanking or praising particular people, does not count either."
  },
  "spam": {
    "type": "noul",
    "instructions": "Is `post` meaningless noise or flooding that no reader could take as a message, such as garbled or random characters, keyboard mashing, one word or sound repeated dozens of times, walls of emoji, or filler posted only to fill up or disrupt a thread? Answer no if `post` is a short conventional reaction or net slang that readers understand, such as laughter (\"ｗｗｗ\", \"草\", \"lol\"), applause (\"8888\"), or an abbreviation like \"ｋｗｓｋ\", even when it consists of repeated characters. Also answer no for a short transcription of a sound, scream, sung line or noise heard in a video (such as ｲ゛ｪ゛ｲ゛ｪ゛, ﾜﾁｮﾜﾁｮ, ﾆﾁﾆﾁ), a volume or timing marker, or an abbreviation a community understands (such as rkgk). A drawn-out cheer, scream or sound effect typed while watching (such as a long うおおお or ドドドド), a well-known keyboard-mash meme for panic, or a meme chant repeated a few times does not count either."
  }
};
// ページの種類の 5 問（P）。state は { url, title, first_texts }
export const PAGE_QUESTIONS = {
  "reference": {
    "type": "noul",
    "instructions": "Is this web page a reference page that explains words, terms or topics, such as a dictionary, a glossary, a slang dictionary or an encyclopedia article (including articles that list or explain offensive words, slurs or hate speech)? A discussion thread, a news article, a social media feed or a story is not."
  },
  "fiction": {
    "type": "noul",
    "instructions": "Is this web page the text of a story or creative work (a chapter of a novel or fan fiction, a script, song lyrics, a poem), a ranking or list of novels or web fiction that shows the stories' own titles and catchphrases, or a collection of comic captions or jokes (such as 大喜利 answers or captions written for a funny photo)? A list of news articles, headlines or blog posts, a review, or a discussion about a story is not."
  },
  "fandom": {
    "type": "noul",
    "instructions": "Is this web page a wiki, guide or fan encyclopedia about a game, an anime, a manga, a film or its characters (for example a page about a game boss or a character, with quotes of their lines)?"
  },
  "discussion": {
    "type": "noul",
    "instructions": "Is this web page mainly a place where users post their own comments or replies to each other, such as a forum thread, a comment section, a Q&A page, a review list or a social media feed?"
  },
  "news": {
    "type": "noul",
    "instructions": "Is this web page a news article or a list of news headlines?"
  }
};
// 種類ごとの組は、site の 1 組（QUESTIONS_Q5）と上の表から組み立てる（組を足すときは表に 1 行）。組み立てた結果の指紋はテストが止める
const DIRECT_HEAD = 'The content is one post or comment from the web (any language). ';
export function questionsForKind(x, base = QUESTIONS_Q5) {
  const out = {};
  for (const [k, q] of Object.entries(base)) {
    if (!q.instructions.startsWith(DIRECT_HEAD)) throw new Error(`${k}: site の頭の 1 文が見つかりません`);
    const f0 = q.criteria.false, at = [];
    for (const [mark, text] of (x.add && x.add[k]) || []) { // 目印は site の文の中で探し、足すのはまとめて（足した文の中で目印を探さない）
      const i = f0.indexOf(mark);
      if (i < 0 || i !== f0.lastIndexOf(mark)) throw new Error(`${k}: 目印が 1 か所に決まりません`);
      at.push([i + mark.length, text]);
    }
    let f = f0;
    for (const [i, text] of at.sort((a, b) => b[0] - a[0])) f = f.slice(0, i) + text + f.slice(i);
    out[k] = { type: q.type, instructions: x.head + q.instructions.slice(DIRECT_HEAD.length), criteria: { true: q.criteria.true, false: f } };
  }
  for (const [k, q] of Object.entries(x.more || {})) out[k] = q; // 足す問い（頭の 1 文ごと丸ごと）
  return out;
}
// 今の組（種類 → 組）。site は上の QUESTIONS_Q5、ほかは KIND_EXTRA_Q5 の行から組み立てる
export const QUESTIONS_SETS_Q5 = { site: QUESTIONS_Q5, ...Object.fromEntries(Object.entries(KIND_EXTRA_Q5).map(([k, x]) => [k, questionsForKind(x, QUESTIONS_Q5)])) };
// 行の種類 → 自分のキーの経路で聞く 3 問（知らない種類は site）
export const QUESTIONS_DIRECT = QUESTIONS_Q5; // 今の site の組（q5）
export const QUESTIONS_BY_KIND = QUESTIONS_SETS_Q5;

// 高度な設定画面で表示・編集するための既定の問い一覧
const DEFAULT_LABELS = { attack: '攻撃的', manip: '操作的', wrap: 'ごまかした攻撃' };
export const DEFAULT_QUESTIONS_LIST = Object.entries(QUESTIONS_Q5).map(([key, q]) => ({
  key,
  label: DEFAULT_LABELS[key] || key,
  instructions: q.instructions,
  trueCriteria: (q.criteria && q.criteria.true) || '',
  falseCriteria: (q.criteria && q.criteria.false) || '',
}));

// カスタム問い配列を jev API の questions オブジェクトへ変換
export function buildCustomQuestionMap(list) {
  const out = {};
  for (const q of list || []) {
    const obj = { type: 'noul', instructions: q.instructions };
    if (q.trueCriteria || q.falseCriteria) {
      obj.criteria = {};
      if (q.trueCriteria) obj.criteria.true = q.trueCriteria;
      if (q.falseCriteria) obj.criteria.false = q.falseCriteria;
    }
    out[q.key] = obj;
  }
  return out;
}

// ---- 話題の問い（試作。基本の組とは別の依頼で聞くので、基本の組の点数は変わらない） ----
// 文は state の post の欄に入れる。t5 で gossip を外した
export const TOPIC_VERSION = 't6'; // 話題の問いや並びを変えたら上げる（test/jev.test.mjs が、上げ忘れを止める）
// t5（〜2026-11-24）: lump が広かった（ほめる・中立のひとくくりも当てた）。文は git の履歴にある
// t3（〜2026-11-21）: B・C・D・G＋G2＋G3・H・I・J の前の 8 問（文は git の履歴にある）
// t2（〜2026-11-15）: spam の行が無い 7 問
// t1（〜2026-11-14）: celeb・politics・social の問いが広かった（芸能の話全般／政治家・政党・政府／社会的争点に犯罪・治安を含む）。行の名前と選択肢の名前も違う
export const TOPICS = globalThis.JEV_TOPICS.map((x) => x[0]);
// 話題の 7 問（t6）: 文は TOPIC_QUESTIONS_T6（t4 から gossip を外し、spam の文を替え（t5）、lump を lump3 に替えたもの）。並びは JEV_TOPICS と同じ（テストで止める）
export const TOPIC_QUESTIONS = Object.fromEntries(TOPICS.map((k) => [k, TOPIC_QUESTIONS_T6[k]]));
export const DEFAULT_TOPIC_QUESTIONS_LIST = globalThis.JEV_TOPICS.map(([key, label]) => ({
  key,
  label,
  instructions: TOPIC_QUESTIONS[key].instructions,
}));
const PAGE_LABELS = { reference: '辞書・百科事典', fiction: '小説・創作', fandom: 'ゲーム・アニメ wiki', discussion: '掲示板・SNS', news: 'ニュース' };
export const DEFAULT_PAGE_QUESTIONS_LIST = Object.entries(PAGE_QUESTIONS).map(([key, q]) => ({
  key,
  label: PAGE_LABELS[key] || key,
  instructions: q.instructions,
}));
// nw = 攻撃とみなさない語のうち、この文に入っている語（あれば、どの問いにも注を足す）
export function buildTopicRequest(text, model, nw = [], customTopics = null) {
  let post = String(text).slice(0, MAX_TEXT);
  if (post.toWellFormed) post = post.toWellFormed();
  const qMap = customTopics
    ? Object.fromEntries(TOPICS.map((k) => [k, { type: 'noul', instructions: customTopics[k] || TOPIC_QUESTIONS[k].instructions }]))
    : TOPIC_QUESTIONS;
  return { model, state: { post }, questions: globalThis.jevWithNote(qMap, nw) };
}
export function parseTopics(body) {
  const answers = body && body.answers;
  if (!answers || typeof answers !== 'object') throw jevErr(globalThis.jevM('err_noAnswers'));
  const out = {};
  for (const c of TOPICS) {
    const a = answers[c], v = a && a.noul;
    if (!a || a.type !== 'noul' || typeof v !== 'number' || !(v >= 0 && v <= 1)) throw jevErr(globalThis.jevM('err_badAnswer', [c]));
    out[c] = v;
  }
  return out;
}

// ---- ページの種類（P。ページごとに 1 回） ----
// state は { url, title, first_texts }（url は # と追跡用の印を落として 300 字まで、title は 200 字まで、first_texts は最初の文 6 件を「 / 」でつないで 900 字まで）
export const PAGE_VERSION = 'p2'; // PAGE_QUESTIONS を変えたら上げる（覚え書きの鍵に入る）
// p1（〜2026-11-24）: fiction が狭かった（小説のランキング・一覧のページや、大喜利の答えの集まりを含まない）。p2 は fiction を fiction4 に替えた。文は git の履歴にある
export const PAGE_KEYS = Object.keys(PAGE_QUESTIONS);
const clip = (v, n) => { let t = String(v || '').slice(0, n); if (t.toWellFormed) t = t.toWellFormed(); return t; };
// 送る文の切り方（中継も 3,000 字で切る。当たった語を切ったあとの文で決めるため、背景が先に切る）
export const clipText = (text) => clip(text, MAX_TEXT);
export function buildPageRequest(page, model, customPages = null) {
  const p = page || {};
  const qMap = customPages
    ? Object.fromEntries(PAGE_KEYS.map((k) => [k, { type: 'noul', instructions: customPages[k] || PAGE_QUESTIONS[k].instructions }]))
    : PAGE_QUESTIONS;
  return { model, state: { url: clip(p.url, 300), title: clip(p.title, 200), first_texts: clip(p.first, 900) }, questions: qMap };
}
export function parsePage(body) { return parseAnswers(body, PAGE_KEYS); }

// 直接の経路の依頼（新しい 3 問）。中継の経路は文だけを送り、問いは中継が組む（buildFetch）
export function buildRequest(text, model, questions = QUESTIONS_DIRECT, nw = []) {
  let state = String(text).slice(0, MAX_TEXT);
  if (state.toWellFormed) state = state.toWellFormed(); // 絵文字の途中で切れた半端な符号を送らない
  return { model, state, questions: globalThis.jevWithNote(questions, nw) };
}
// 今の 3 問（q2 = 3.1.0 までの依頼で中継が聞く問い）の依頼。拡張機能は使わない。前の版の buildRequest と同じ形を残す
export const buildRequestQ2 = (text, model) => buildRequest(text, model, QUESTIONS);

// 応答から 3 つの点数 (各 0〜1) を取り出す。keys は呼んだ経路の組の鍵（省くと q2 = 中継の鍵）。形が違えば例外。
export function parseAnswers(body, keys = CATS) {
  const answers = body && body.answers;
  if (!answers || typeof answers !== 'object') throw jevErr(globalThis.jevM('err_noAnswers'));
  const out = {};
  for (const c of keys) {
    const a = answers[c];
    const v = a && a.noul;
    if (!a || a.type !== 'noul' || typeof v !== 'number' || !(v >= 0 && v <= 1)) {
      throw jevErr(globalThis.jevM('err_badAnswer', [c]));
    }
    out[c] = v;
  }
  return out;
}

// ふつうの決まりだけ: 点数の束の組（scores.qv。無ければ q2）の main の鍵（q5 系は attack・manip）で見る。
// 包み紙・話題の行まで含めた決まりは defaults.js の jevVerdict（ページとポップアップはそちらを呼ぶ）
export function verdict(scores, settings) {
  let top = null, score = 0;
  for (const c of globalThis.jevMainKeys(scores.qv)) {
    if (settings.cats[c] && scores[c] > score) { top = c; score = scores[c]; }
  }
  return { hide: top !== null && score >= settings.threshold, top, score };
}

// ---- 経路（自分のキー = 直接 TypeSafe / キーなし = 無料枠の中継） ----
export const routeOf = (apiKey) => (apiKey ? 'direct' : 'relay');

// 中継（/v2/judge）へ送る中身。問いの文は送らない（中継が自分の写しで組む）。送るのは依頼の種類・組の名前・文・当たった語だけ
// kind: 'base'（set = 行の種類の組の名前）/ 'topic' / 'page'（url・title・first）
export function buildRelayBody(text, { topic = false, kind = 'site', nw = [] } = {}) {
  if (topic === 'page') { const p = text || {}; return { kind: 'page', url: clip(p.url, 300), title: clip(p.title, 200), first: clip(p.first, 900) }; }
  const t = clip(text, MAX_TEXT), w = Array.isArray(nw) && nw.length ? { nw } : {};
  return topic ? { kind: 'topic', text: t, ...w } : { kind: 'base', set: globalThis.jevKind(kind), text: t, ...w };
}
// topic: false = 基本の組 / true = 話題 / 'page' = ページの種類（text の代わりに { url, title, first } を渡す）
// 3.2.0 から、無料枠（中継）でも全部の依頼を同じ組で聞く。注（攻撃とみなさない語）は、自分のキーなら手元で足し、無料枠なら中継が足す
export function buildFetch(text, { apiKey, model, installId, topic = false, kind = 'site', nw = [], customQuestions = null, customTopicQuestions = null, customPageQuestions = null }) {
  const common = { method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
  if (routeOf(apiKey) === 'direct') {
    const qMap = Array.isArray(customQuestions) && customQuestions.length ? buildCustomQuestionMap(customQuestions) : QUESTIONS_BY_KIND[globalThis.jevKind(kind)];
    const body = topic === 'page' ? buildPageRequest(text, model, customPageQuestions) : topic ? buildTopicRequest(text, model, nw, customTopicQuestions) : buildRequest(text, model, qMap, nw);
    return { url: ENDPOINT, init: { ...common, headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) } };
  }
  // 中継へ送るのは、上の中身と、拡張機能ごとの乱数の ID だけ（質問文とモデルは中継が組む）
  return { url: RELAY_JUDGE, init: { ...common, headers: { 'X-Install-Id': installId, 'Content-Type': 'application/json' }, body: JSON.stringify(buildRelayBody(text, { topic, kind, nw })) } };
}

export function newInstallId() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 中継の 1 日は UTC の日付で切り替わる（= 日本時間の午前 9 時）
export function nextRelayDay(now = Date.now()) {
  return (Math.floor(now / 86400e3) + 1) * 86400e3 + 5000;
}

export const LIMIT_RECHECK = 60 * 60e3;
export const RELAY_MODEL = 'jev-latest'; // 中継が使うモデル（覚え書きの鍵に使う）
export const relayDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
// 中継のエラーコード → { msg: ポップアップに出す文の値, pause: 休む ms（0 = 休まない）, retry: すぐ聞き直してよいか, long: アイコンに「休」を出す休みの名前（'soft' は一時的で、休みが明けたら確かめ直す。ほかはその日のうちは戻らない） }
// 戻る時刻（日本語の文は「日本時間の午前 9 時」と書き、差し込みは使わない）
export function relayFailure(code, status, now = Date.now()) {
  const untilReset = nextRelayDay(now) - now, M = globalThis.jevM, at = () => globalThis.jevResetTime(now);
  switch (code) {
    case 'free_tier_ended': return { msg: M('relay_ended'), pause: 60 * 60e3, retry: false, long: 'ended' };
    case 'free_tier_unavailable': return { msg: M('relay_unavailable'), pause: 15 * 60e3, retry: false, long: 'soft' };
    // 戻る時刻までまとめて休まない: 手元の時計が中継より進んでいると、戻った直後の断りで丸 1 日休んでしまう。1 時間ごとに 1 回だけ確かめる
    case 'user_limit': return { msg: M('relay_userLimit', [at()]), pause: Math.min(untilReset, LIMIT_RECHECK), retry: false, long: 'free' };
    case 'ip_limit':
    case 'ip_ids': return { msg: M('relay_ipLimit', [at()]), pause: Math.min(untilReset, LIMIT_RECHECK), retry: false, long: 'free' };
    // 3.2.0 から: 無料枠の全体の 1 日の上限に届いた（全員の無料枠がその日は止まる）。日の切り替わり（UTC）まで休む
    case 'total_limit': return { msg: M('relay_totalLimit', [at()]), pause: Math.min(untilReset, LIMIT_RECHECK), retry: false, long: 'free' }; // 時計のずれに備え、1 時間ごとに確かめ直す
    case 'forbidden': return { msg: M('relay_forbidden'), pause: 15 * 60e3, retry: false, long: 'soft' };
    case 'bad_request': return { msg: M('relay_badRequest'), pause: 0, retry: false };
    case 'upstream_unreachable': return { msg: M('relay_unreachable'), pause: 0, retry: true };
    case 'upstream_error': return { msg: M('relay_upstream', [status]), pause: 0, retry: true };
    default: return { msg: M('relay_other', [status]), pause: 0, retry: status === 408 || status === 429 || status >= 500 };
  }
}

export function budgetOf(headers) { // 応答ヘッダ → 今日の無料枠の残り（0〜1）。読めなければ null
  const left = Number(headers.get('x-budget-left-usd')), total = Number(headers.get('x-budget-total-usd'));
  return headers.get('x-budget-left-usd') !== null && Number.isFinite(left) && total > 0 ? Math.max(0, Math.min(1, left / total)) : null;
}

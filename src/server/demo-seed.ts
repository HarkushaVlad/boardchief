// The demo's made-up boards: a coffee shop's app and a home lab, with cards in every column, a
// review waiting on the owner with pictures to choose from, decisions, a blocked card and notes in
// Unsorted. Every demo visit gets a fresh copy (src/server/demo.ts).
import sharp from "sharp";
import { saveMedia } from "../core/media.ts";
import type { Store } from "../core/store.ts";

const daysAgo = (days: number, hour = 11) => {
  const at = new Date();
  at.setDate(at.getDate() - days);
  at.setHours(hour, 20, 0, 0);
  return at.toISOString();
};

/** A small mock-up of a screen, drawn as SVG: how a variant to choose from looks. */
async function mockup(title: string, accent: string, rows: string[]): Promise<Uint8Array> {
  const items = rows.map((row, index) => `
    <rect x="40" y="${150 + index * 92}" width="640" height="72" rx="16" fill="#1f1f22"/>
    <circle cx="86" cy="${186 + index * 92}" r="20" fill="${accent}" opacity="0.85"/>
    <text x="124" y="${194 + index * 92}" font-family="sans-serif" font-size="26" fill="#ededed">${row}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${260 + rows.length * 92}">
    <rect width="100%" height="100%" fill="#141416"/>
    <text x="40" y="96" font-family="sans-serif" font-size="40" font-weight="600" fill="#ffffff">${title}</text>
    ${items}
    <rect x="40" y="${170 + rows.length * 92}" width="640" height="64" rx="32" fill="${accent}"/>
    <text x="360" y="${211 + rows.length * 92}" text-anchor="middle" font-family="sans-serif" font-size="26" fill="#ffffff">Оплатити 185 ₴</text>
  </svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

export async function seedDemo(store: Store, mediaRoot: string): Promise<void> {
  // ---------- a coffee shop's app ----------
  const zerno = store.createBoard({ id: "zerno", title: "Кав'ярня «Зерно»" }).id;
  const card = (input: Parameters<Store["createCard"]>[1], actor: "owner" | "agent" = "agent") => store.createCard(zerno, { position: "bottom", ...input }, actor);

  for (const [title, tags] of [
    ["Програма лояльності: кожна десята кава в подарунок", ["owner", "ідея"]],
    ["Темна тема в застосунку", ["agent", "дизайн"]],
    ["Передзамовлення на певний час", ["agent", "замовлення"]],
    ["Оцінка напою після отримання", ["agent", "відгуки"]],
  ] as const) card({ title, tags: [...tags] }, "owner");

  const firebase = card({ title: "Створити проєкт у Firebase для сповіщень", status: "todo", goal: "Без проєкту застосунок не може надсилати push-сповіщення.", nextStep: "Власник створює проєкт і додає ключ у налаштування.", tags: ["owner", "сповіщення"] }, "owner");
  const push = card({ title: "Сповіщення, коли замовлення готове", status: "todo", doneWhen: ["Сповіщення приходить за 5 секунд після позначки баристи", "Натискання відкриває замовлення"], tags: ["agent", "сповіщення"] });
  store.updateCard(zerno, push.id, { blockedBy: firebase.id }, "agent");
  card({ title: "Оплата через Apple Pay і Google Pay", status: "todo", doneWhen: ["Оплата проходить в обох гаманцях", "Невдала оплата не створює замовлення"], tags: ["agent", "оплата"] });

  const menu = card({
    title: "Меню з фото й фільтром за алергенами",
    status: "in-progress",
    doneWhen: ["У кожної позиції є фото", "Фільтр ховає напої з обраними алергенами", "Меню відкривається менш ніж за секунду"],
    statusNote: "Фото й фільтр готові, залишилось пришвидшити перше відкриття.",
    nextStep: "Стиснути фото й вантажити їх, коли позиція з'являється на екрані.",
    tags: ["agent", "меню"],
  });
  store.recordDecision(zerno, menu.id, { text: "Алергени беремо з картки техпроцесу кожного напою, а не вводимо вручну: так меню не розходиться з кухнею.", by: "owner", at: daysAgo(2) }, "agent");
  card({ title: "Карта точок з годинами роботи", status: "in-progress", statusNote: "Карта показує три точки, години ще захардкоджені.", nextStep: "Брати години з таблиці адміністратора.", tags: ["agent", "карта"] });

  // Waiting on the owner: a review with a choice between two looks, steps and a note.
  const cart = card({ title: "Новий екран кошика", status: "in-progress", doneWhen: ["Кошик видно без прокрутки на телефоні", "Можна змінити кількість і молоко"], tags: ["agent", "дизайн"] });
  const variants = [
    await saveMedia(mediaRoot, zerno, { name: "Варіант A.png", type: "image/png", bytes: await mockup("Кошик", "#c2703d", ["Капучино · 75 ₴", "Флет вайт · 70 ₴", "Круасан · 40 ₴"]) }),
    await saveMedia(mediaRoot, zerno, { name: "Варіант B.png", type: "image/png", bytes: await mockup("Ваше замовлення", "#3d7fc2", ["Капучино, вівсяне", "Флет вайт", "Круасан з мигдалем"]) }),
  ];
  store.askOwner(zerno, cart.id, {
    note: "Зробив два варіанти кошика: A ближчий до фірмових кольорів, B спокійніший. Обидва вміщаються на екран iPhone SE.",
    questions: [
      { prompt: "Який варіант кошика лишаємо?", kind: "choice", options: ["Варіант A", "Варіант B"], media: [{ ...variants[0]!, caption: "Варіант A" }, { ...variants[1]!, caption: "Варіант B" }] },
      { prompt: "Показувати час очікування біля кнопки оплати?", kind: "yes-no" },
    ],
    checks: ["Додай два напої й зміни молоко в одному", "Відкрий кошик на телефоні: кнопку оплати видно без прокрутки"],
  });

  const students = card({ title: "Знижка 15% для студентів", status: "in-progress", tags: ["agent", "оплата"] });
  store.askOwner(zerno, students.id, {
    note: "Знижка вмикається після перевірки студентського квитка за номером. Квиток перевіряємо раз на семестр.",
    questions: [{ prompt: "Чи діє знижка разом з програмою лояльності?", kind: "yes-no" }, { prompt: "Що робити, якщо квиток не знайдено?", kind: "text" }],
  });

  const speed = card({ title: "Головний екран відкривається за пів секунди", status: "in-progress", tags: ["agent", "швидкість"] });
  store.askOwner(zerno, speed.id, { note: "Було 2,1 с на старому Android, стало 0,48 с: меню тепер вантажиться частинами.", checks: ["Відкрий застосунок на найстарішому телефоні, який є під рукою"] });

  // Answered by the owner: back with the agent.
  const receipt = card({ title: "Чек на пошту після оплати", status: "in-progress", tags: ["agent", "оплата"] });
  const asked = store.askOwner(zerno, receipt.id, { note: "Чек надсилається одразу після оплати.", checks: ["Оплати замовлення й перевір пошту"] });
  store.respondToReview(zerno, receipt.id, { verdict: "send-back", checks: { [asked.review!.checks[0]!.id]: "Чек прийшов, але без назви точки" }, comment: "Додай адресу точки, де забирати." });

  for (const [title, decision] of [
    ["Вхід за номером телефону", "Вхід лише за номером телефону з кодом у SMS: пароль для кави зайвий."],
    ["Історія замовлень", "Показуємо останні 30 замовлень, старіші приховані за кнопкою."],
    ["Логотип і фірмові кольори", "Теракотовий як акцентний колір, решта нейтральна."],
  ] as const) {
    const done = card({ title, status: "in-progress", tags: ["agent"] });
    store.recordDecision(zerno, done.id, { text: decision, by: "owner", at: daysAgo(9) }, "agent");
    store.askOwner(zerno, done.id, { note: "Готово." });
    store.respondToReview(zerno, done.id, { verdict: "done" });
  }
  const archived = card({ title: "Доставка кур'єром", tags: ["ідея"] }, "owner");
  store.moveCard(zerno, archived.id, { status: "archived" });

  store.addUnsorted(zerno, { text: "Бариста просять друкувати замовлення одразу на принтер\nЛатте art у фото меню виглядає неоднаково — перезняти\nБаг: після оплати іноді двічі показується «Дякуємо»" });
  store.addUnsorted(zerno, { text: "Подумати про підписку на каву на місяць" });

  // ---------- a home lab ----------
  const lab = store.createBoard({ id: "homelab", title: "Домашня лабораторія" }).id;
  const labCard = (input: Parameters<Store["createCard"]>[1], actor: "owner" | "agent" = "agent") => store.createCard(lab, { position: "bottom", ...input }, actor);
  labCard({ title: "Резервні копії фото на другий диск щоночі", status: "todo", doneWhen: ["Копія за ніч повна", "Звіт приходить у Telegram"], tags: ["agent", "бекапи"] });
  labCard({ title: "Перейти на ZFS", tags: ["owner", "диски"] }, "owner");
  const vpn = labCard({ title: "VPN додому з телефона", status: "in-progress", tags: ["agent", "мережа"] });
  store.askOwner(lab, vpn.id, {
    note: "WireGuard піднятий на роутері, телефон підключається з мобільного інтернету.",
    questions: [{ prompt: "Пускати через VPN увесь трафік чи лише домашню мережу?", kind: "choice", options: ["Увесь трафік", "Лише домашню мережу"] }],
    checks: ["Вимкни Wi-Fi на телефоні й відкрий домашню медіатеку"],
  });
  labCard({ title: "Моніторинг температури сервера", status: "in-progress", statusNote: "Датчики читаються, графік є.", nextStep: "Сповіщення, коли температура вище 70°.", tags: ["agent", "моніторинг"] });
}

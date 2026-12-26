import assert from "node:assert/strict"
import test from "node:test"

import {
  CARD_DECKS,
  CARD_TYPES,
  GENRES,
  LIMITATIONS,
  PRACTICE_CARDS,
  THEMES,
  baseCardIndex,
  cardById,
  cardNumber,
  chooseReplacement,
  dailyRoomCode,
  decksForRoom,
  generateRoomCode,
  hashString,
  isValidCards,
  mulberry32,
  normalizeRoomCode,
  pickInitialCards,
  roomFromSearch,
  shuffle,
} from "../assets/js/game-cards/core.js"

test("колоды содержат по 16 карточек, а практика — полный текст с тремя ограничениями", () => {
  assert.equal(PRACTICE_CARDS.length, 16)
  assert.equal(GENRES.length, 16)
  assert.equal(LIMITATIONS.length, 16)
  assert.equal(THEMES.length, 16)
  assert.equal(CARD_TYPES.length, 4)
  for (const type of CARD_TYPES) {
    assert.equal(CARD_DECKS[type].length, 16)
    assert.equal(new Set(CARD_DECKS[type].map((card) => card.id)).size, 16)
    assert.deepEqual(
      CARD_DECKS[type].map((card) => card.number),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    )
  }
  for (const card of PRACTICE_CARDS) {
    assert.equal(card.restrictions.length, 3, `${card.title}: три ограничения`)
    assert.deepEqual(card.restrictions.map((item) => item.key), ["а", "б", "в"], `${card.title}: ключи ограничений`)
    assert.ok(card.restrictions.every((item) => item.text.trim().length > 0), `${card.title}: пустое ограничение`)
    assert.ok(card.loop.trim().length > 0 && card.feeling.trim().length > 0 && card.observe.trim().length > 0, `${card.title}: пустое поле`)
  }
  assert.equal(PRACTICE_CARDS[0].title, "Крестики-нолики")
  assert.equal(PRACTICE_CARDS[0].restrictions.length, 3)
  assert.equal(PRACTICE_CARDS[0].restrictions[0].key, "а")
  assert.match(PRACTICE_CARDS[0].observe, /меньше предсказуемости/)
  assert.equal(PRACTICE_CARDS[2].title, "Тетрис")
  assert.equal(PRACTICE_CARDS[4].title, "Угадай число")
  assert.equal(PRACTICE_CARDS[7].title, "Раннер-демка")
  assert.equal(PRACTICE_CARDS[7].subtitle, "или ваша демка с сайта")
  assert.equal(GENRES[6].title, "Защита башни")
  assert.equal(GENRES[6].en, "TOWER DEFENSE")
  assert.equal(LIMITATIONS[4].title, "Не останавливайся!")
  assert.equal(THEMES[4].title, "Подземелье")
  assert.equal(THEMES[7].title, "Постапокалипсис")
  assert.equal(PRACTICE_CARDS[8].title, "Flappy Bird")
  assert.equal(PRACTICE_CARDS[15].title, "Текстовый квест")
  assert.equal(GENRES[15].title, "Песочница")
  assert.equal(LIMITATIONS[15].title, "Только звук")
  assert.equal(THEMES[15].title, "Киберпанк")
})

test("перемешивание колоды детерминировано для комнаты", () => {
  const first = decksForRoom("room-a")
  const second = decksForRoom("room-a")
  const third = decksForRoom("room-b")
  assert.deepEqual(first, second)
  for (const type of CARD_TYPES) {
    assert.deepEqual([...first[type]].sort(), [...CARD_DECKS[type].map((card) => card.id)].sort())
  }
  assert.notDeepEqual(first, third)
  assert.equal(hashString("room-a"), hashString("room-a"))
  const randomA = mulberry32(42)
  const randomB = mulberry32(42)
  assert.deepEqual(shuffle([1, 2, 3, 4, 5], randomA), shuffle([1, 2, 3, 4, 5], randomB))
  assert.notEqual(generateRoomCode(mulberry32(1)), generateRoomCode(mulberry32(2)))
})

test("на шестнадцать мест все четыре колоды распределяются без повторов", () => {
  const room = "class-16"
  for (let seat = 0; seat < 16; seat += 1) {
    for (const type of CARD_TYPES) {
      assert.equal(new Set(Array.from({ length: 16 }, (_, index) => baseCardIndex(type, index))).size, 16)
    }
  }
  const picks = Array.from({ length: 16 }, (_, seat) => pickInitialCards(room, seat, {}))
  for (const type of CARD_TYPES) {
    assert.equal(new Set(picks.map((cards) => cards[type])).size, 16, `${type}: шестнадцать разных карточек`)
  }
  // И все шестнадцать наборов проходят проверку данных.
  for (const cards of picks) assert.equal(isValidCards(cards), true)
})

test("первые шестнадцать участников получают разные карточки практики; семнадцатый — вынужденный повтор", () => {
  const room = "class-16"
  const picks = Array.from({ length: 16 }, (_, seat) => pickInitialCards(room, seat, {}))
  assert.equal(new Set(picks.map((cards) => cards.practice)).size, 16)
  const used = {
    practice: new Set(picks.map((cards) => cards.practice)),
    genre: new Set(picks.map((cards) => cards.genre)),
    limitation: new Set(picks.map((cards) => cards.limitation)),
    theme: new Set(picks.map((cards) => cards.theme)),
  }
  const seventeenth = pickInitialCards(room, 16, used)
  assert.equal(used.practice.has(seventeenth.practice), true)
  assert.equal(isValidCards(seventeenth), true)
})

test("новая карточка практики выбирается только из свободных", () => {
  const room = "swap-room"
  const deck = decksForRoom(room).practice
  const current = deck[0]
  const used = new Set(deck.slice(1, 15))
  const free = new Set([deck[15]])
  for (let index = 0; index < 20; index += 1) {
    const replacement = chooseReplacement({
      roomCode: room,
      type: "practice",
      currentId: current,
      used,
      allowUsed: false,
      random: mulberry32(index),
    })
    assert.equal(free.has(replacement), true)
  }
  // Если все остальные заняты — свободной замены нет, это защищает уникальность.
  const allUsed = new Set(deck.filter((id) => id !== current))
  assert.equal(
    chooseReplacement({ roomCode: room, type: "practice", currentId: current, used: allUsed, allowUsed: false }),
    null,
  )
  const fallback = chooseReplacement({
    roomCode: room,
    type: "practice",
    currentId: current,
    used: allUsed,
    allowUsed: true,
  })
  assert.ok(fallback && fallback !== current)
})

test("в щадящих колодах можно выбрать занятую карточку, если свободных нет", () => {
  const room = "soft-room"
  const deck = decksForRoom(room).genre
  const current = deck[0]
  const used = new Set(deck.filter((id) => id !== current))
  const replacement = chooseReplacement({
    roomCode: room,
    type: "genre",
    currentId: current,
    used,
    allowUsed: true,
    random: mulberry32(3),
  })
  assert.ok(replacement && replacement !== current)
  assert.equal(used.has(replacement), true)
})

test("коды комнат нормализуются, а комната по умолчанию — ежедневная", () => {
  assert.equal(normalizeRoomCode("  Game-42  "), "game-42")
  assert.equal(normalizeRoomCode("плохо!"), "")
  assert.equal(normalizeRoomCode(""), "")
  assert.equal(dailyRoomCode(new Date(2026, 11, 26)), "day-20261226")
  assert.equal(dailyRoomCode(new Date(2027, 0, 1)), "day-20270101")
  assert.deepEqual(roomFromSearch("", new Date(2026, 11, 26)), { code: "day-20261226", isDaily: true })
  assert.deepEqual(roomFromSearch("?room=class-a", new Date(2026, 11, 26)), { code: "class-a", isDaily: false })
  assert.deepEqual(roomFromSearch("?room=bad%20room", new Date(2026, 11, 26)), { code: "day-20261226", isDaily: true })
  assert.equal(generateRoomCode(() => 0).length, 6)
})

test("утилиты карточек: номер, поиск и валидация", () => {
  assert.equal(cardNumber(1), "01 / 16")
  assert.equal(cardNumber(16), "16 / 16")
  assert.equal(cardById("theme", "school").title, "Школа")
  assert.equal(cardById("theme", "nope"), null)
  assert.equal(
    isValidCards({ practice: "tic-tac-toe", genre: "platformer", limitation: "one-button", theme: "school" }),
    true,
  )
  assert.equal(
    isValidCards({ practice: "tic-tac-toe", genre: "platformer", limitation: "one-button" }),
    false,
  )
  assert.equal(isValidCards({ ...pickInitialCards("x", 0) }), true)
})

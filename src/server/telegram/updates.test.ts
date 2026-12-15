import { describe, expect, it } from "vitest";
import { startUpdate } from "./testing";
import { parseStartCommand } from "./updates";

describe("parseStartCommand", () => {
  it("reads /start <code> in a private chat", () => {
    const command = parseStartCommand(
      startUpdate({ chatId: 555001, code: "Abc_123-x", username: "mestre_teste", languageCode: "pt-br" }),
    );
    expect(command).toEqual({
      chatId: 555001,
      chatType: "private",
      chatTitle: null,
      fromUsername: "mestre_teste",
      languageCode: "pt-br",
      code: "Abc_123-x",
    });
  });

  it("reads /start@bot <code> from a group and ignores another bot's command", () => {
    const update = startUpdate({
      chatId: -1009990001,
      chatType: "supergroup",
      chatTitle: "Equipe Casa Prumo",
      code: "groupcode",
      botUsername: "casaprumo_mock_bot",
    });
    expect(parseStartCommand(update, "CasaPrumo_Mock_Bot")).toMatchObject({
      chatType: "supergroup",
      chatTitle: "Equipe Casa Prumo",
      code: "groupcode",
    });
    expect(parseStartCommand(update, "other_bot")).toBeNull();
  });

  it("gives null for a bare /start and an empty code for a payload that cannot be ours", () => {
    expect(parseStartCommand(startUpdate({ chatId: 1 }))?.code).toBeNull();
    const weird = startUpdate({ chatId: 1, code: "x" });
    (weird.message as { text: string }).text = "/start <script>";
    expect(parseStartCommand(weird)?.code).toBe("");
  });

  it("ignores anything that is not a /start message", () => {
    for (const update of [
      null,
      "text",
      {},
      { message: { text: "hello", chat: { id: 1, type: "private" } } },
      { message: { text: "/starter x", chat: { id: 1, type: "private" } } },
      { message: { text: "/start x", chat: { id: "1", type: "private" } } },
      { message: { text: "/start x", chat: { id: 1, type: "secret" } } },
      { edited_message: { text: "/start x", chat: { id: 1, type: "private" } } },
    ])
      expect(parseStartCommand(update)).toBeNull();
  });
});

// @ts-check
/**
 * Wires the demo page to POST /recommend. Everything the API returns is model-written
 * text, so it is only ever inserted with textContent, never as HTML.
 */
import {
  EXAMPLE_PROMPTS,
  errorMessage,
  isAgentResponse,
  LOADING_MESSAGE,
  MAX_MESSAGE_LENGTH,
  retryAfterSeconds,
  SLOW_AFTER_MS,
  SLOW_MESSAGE,
  shortId,
  turnsWithClarification,
  turnsWithMessage,
} from "./demo.js";

/** @typedef {import("./demo.js").Turn} Turn */

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @returns {T}
 */
function byId(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return /** @type {T} */ (element);
}

/** @type {HTMLOListElement} */
const thread = byId("thread");
/** @type {HTMLFormElement} */
const form = byId("ask");
/** @type {HTMLTextAreaElement} */
const input = byId("message");
/** @type {HTMLButtonElement} */
const send = byId("send");
/** @type {HTMLElement} */
const counter = byId("counter");
/** @type {HTMLElement} */
const examples = byId("examples");
/** @type {HTMLButtonElement} */
const restart = byId("restart");

/** @type {Turn[]} */
let turns = [];
let finished = false;
let busy = false;

/**
 * @param {string} tag
 * @param {string} [className]
 * @param {string} [text]
 */
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** @param {HTMLElement} node */
function addToThread(node) {
  const item = element("li");
  item.append(node);
  thread.append(item);
  item.scrollIntoView({ behavior: "smooth", block: "end" });
  restart.hidden = false;
  return item;
}

/**
 * @param {string} question
 * @param {string[] | undefined} choices
 */
function showClarification(question, choices) {
  const bubble = element("div", "bubble agent");
  bubble.append(element("p", "", question));
  if (choices?.length) {
    const options = element("div", "choices");
    for (const choice of choices) {
      const button = /** @type {HTMLButtonElement} */ (element("button", "chip", choice));
      button.type = "button";
      button.addEventListener("click", () => ask(choice));
      options.append(button);
    }
    bubble.append(options);
  }
  addToThread(bubble);
}

/**
 * @param {{ id: string; name: string; why: string }[]} tools
 * @param {string} explanation
 */
function showRecommendation(tools, explanation) {
  const block = element("section", "bubble agent result");
  block.append(element("p", "explanation", explanation));
  const list = element("ul", "products");
  for (const tool of tools) {
    const card = element("li", "product");
    card.append(element("h3", "", tool.name));
    const source = element("p", "source", `From the catalogue · ID ${shortId(tool.id)}`);
    source.title = `Catalogue ID ${tool.id}`;
    card.append(source);
    card.append(element("p", "why", tool.why));
    list.append(card);
  }
  block.append(list);
  block.append(
    element(
      "p",
      "fine-print",
      "How it decided: the agent's own reasons, based on the catalogue entries its searches returned. Not financial advice; confirm rates, fees, and eligibility with each provider."
    )
  );
  addToThread(block);
}

/** @param {boolean} value */
function setBusy(value) {
  busy = value;
  send.disabled = value;
  input.disabled = value;
}

/** Choices belong to one question: once it is answered, they stay disabled. */
function retireChoices() {
  for (const button of thread.querySelectorAll(".choices button")) {
    /** @type {HTMLButtonElement} */ (button).disabled = true;
  }
}

/** @param {string} message */
async function ask(message) {
  const text = message.trim();
  if (!text || busy) return;

  const outgoing = turnsWithMessage(turns, text, finished);
  if (outgoing.length === 1 && turns.length > 0)
    thread.append(element("li", "divider", "New question"));
  retireChoices();
  addToThread(element("div", "bubble user", text));
  input.value = "";
  updateCounter();
  setBusy(true);

  const status = element("p", "status", LOADING_MESSAGE);
  status.setAttribute("role", "status");
  const statusItem = addToThread(status);
  const slow = setTimeout(() => {
    status.textContent = SLOW_MESSAGE;
  }, SLOW_AFTER_MS);

  try {
    const response = await fetch("/recommend", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ turns: outgoing }),
    });
    const body = await response.json().catch(() => null);
    statusItem.remove();

    if (!response.ok || !isAgentResponse(body)) {
      const retryAfter = retryAfterSeconds(response.headers.get("retry-after"));
      addToThread(
        element("p", "bubble error", errorMessage(response.ok ? 500 : response.status, retryAfter))
      );
      input.value = text; // keep the question so it can be sent again
      updateCounter();
      return;
    }

    if (body.type === "clarification") {
      turns = turnsWithClarification(outgoing, body.question);
      finished = false;
      showClarification(body.question, body.choices);
    } else {
      turns = outgoing;
      finished = true;
      showRecommendation(body.tools, body.explanation);
    }
  } catch {
    statusItem.remove();
    addToThread(element("p", "bubble error", errorMessage(undefined)));
    input.value = text;
    updateCounter();
  } finally {
    clearTimeout(slow);
    setBusy(false);
    input.focus();
  }
}

function updateCounter() {
  counter.textContent = `${input.value.length.toLocaleString("en-CA")} / ${MAX_MESSAGE_LENGTH.toLocaleString("en-CA")}`;
}

input.maxLength = MAX_MESSAGE_LENGTH;
input.addEventListener("input", updateCounter);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    form.requestSubmit();
  }
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  ask(input.value);
});

for (const prompt of EXAMPLE_PROMPTS) {
  const button = /** @type {HTMLButtonElement} */ (element("button", "chip", prompt));
  button.type = "button";
  button.addEventListener("click", () => ask(prompt));
  examples.append(button);
}

restart.addEventListener("click", () => {
  if (busy) return;
  turns = [];
  finished = false;
  thread.replaceChildren();
  restart.hidden = true;
  input.focus();
});

updateCounter();

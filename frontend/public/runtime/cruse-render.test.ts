import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "./cruse-render.js";

/**
 * renderMarkdown's bare-URL autolink: desk answers carry receipts as
 * plain HashScan / registry URLs, and a receipt that renders as plain
 * text is not a receipt the reader can open. Tested against a minimal
 * DOM stub (no jsdom in this repo) — only the surface renderMarkdown
 * touches: createElement / createTextNode / append / replaceChildren /
 * classList / textContent / href.
 */

type StubEl = {
  tag: string;
  children: Array<StubEl | string>;
  attrs: Record<string, string>;
  text: string;
  classList: { add: (c: string) => void; classes: string[] };
  append: (...nodes: Array<StubEl | string>) => void;
  replaceChildren: (...nodes: Array<StubEl | string>) => void;
};

function makeEl(tag: string): StubEl {
  const el: StubEl = {
    tag,
    children: [],
    attrs: {},
    text: "",
    classList: {
      classes: [],
      add(c: string) {
        this.classes.push(c);
      },
    },
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === "string") el.children.push(n);
        else el.children.push(n);
      }
    },
    replaceChildren(...nodes) {
      el.children = [...nodes];
    },
  };
  return el;
}

function serialize(el: StubEl | string): string {
  if (typeof el === "string") return el;
  const inner = el.children.map(serialize).join("") + el.text;
  const attrs = Object.entries(el.attrs)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join("");
  return `<${el.tag}${attrs}>${inner}</${el.tag}>`;
}

function renderToHtml(text: string): string {
  const container = makeEl("div");
  // renderMarkdown sets el.href etc. directly and reads textContent on
  // code nodes: proxy property writes onto the stub.
  const doc = {
    createElement: (tag: string) => {
      const el = makeEl(tag);
      return new Proxy(el, {
        set(target, prop, value) {
          if (prop === "textContent") {
            target.text = String(value ?? "");
            return true;
          }
          if (typeof prop === "string") {
            target.attrs[prop] = String(value ?? "");
            return true;
          }
          return false;
        },
        get(target, prop) {
          if (prop === "textContent") return target.text;
          return (target as unknown as Record<string | symbol, unknown>)[prop];
        },
      }) as unknown as Element;
    },
    createTextNode: (t: string) => t,
  };
  vi.stubGlobal("document", doc);
  renderMarkdown(container as unknown as Element, text);
  return container.children.map(serialize).join("");
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("renderMarkdown bare-URL autolink", () => {
  it("turns a bare HashScan URL into a link that opens in a new tab", () => {
    const html = renderToHtml(
      "Yes — that tip settled.\n- transaction: 0.0.10854060@1795814052.261371104 (https://hashscan.io/mainnet/transaction/0.0.10854060@1795814052.261371104)",
    );
    expect(html).toContain(
      '<a href="https://hashscan.io/mainnet/transaction/0.0.10854060@1795814052.261371104" target="_blank" rel="noopener noreferrer">https://hashscan.io/mainnet/transaction/0.0.10854060@1795814052.261371104</a>',
    );
  });

  it("leaves trailing sentence punctuation outside the link", () => {
    const html = renderToHtml("See https://example.com/page.");
    expect(html).toContain('href="https://example.com/page"');
    expect(html).toContain("</a>.");
  });

  it("keeps a markdown [text](url) link as one link, not two", () => {
    const html = renderToHtml("See [the receipt](https://hashscan.io/mainnet/tx/1).");
    expect(html).toContain('>the receipt</a>');
    expect(html.match(/<a /g)?.length).toBe(1);
  });

  it("does not linkify a URL inside backticks", () => {
    const html = renderToHtml("Paste `https://example.com` exactly.");
    expect(html).not.toContain("<a ");
    expect(html).toContain("<code>https://example.com</code>");
  });

  it("still renders bold, italic, and code spans", () => {
    const html = renderToHtml("**bold** and *italic* and `code`.");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<code>code</code>");
  });
});

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import Wordmark from "./Wordmark";

describe("Wordmark", () => {
  it("splits Voic white / escape purple so it reads voice escape", () => {
    const html = renderToStaticMarkup(<Wordmark />);
    expect(html).toContain(">Voic<");
    expect(html).toContain(">escape<");
    expect(html).toContain("#ffffff");
    expect(html).toContain("var(--vs-accent");
    expect(html).toContain('aria-label="Voicescape (pronounced voice escape)"');
  });
});

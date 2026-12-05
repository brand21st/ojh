import { describe, expect, it } from "vitest";
import { pickLocalization, type LocalizableTutorial } from "@/modules/tutorials/localization";

const YT_EN = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
const YT_ML = "https://www.youtube.com/watch?v=bbbbbbbbbbb";
const YT_TA = "https://www.youtube.com/watch?v=ccccccccccc";

function tutorial(patch: Partial<LocalizableTutorial> = {}): LocalizableTutorial {
  return { title: "Connect India Post", description: "Base", youtubeUrl: YT_EN, localizations: [], ...patch };
}

describe("pickLocalization", () => {
  it("uses the requested language when it is published", () => {
    const t = tutorial({
      localizations: [{ language: "ta", title: "இணைக்க", description: null, youtubeUrl: YT_TA, status: "published" }],
    });
    expect(pickLocalization(t, "ta")).toMatchObject({ language: "ta", title: "இணைக்க", fellBack: false });
    expect(pickLocalization(t, "ta").video?.provider).toBe("youtube");
  });

  it("falls back to English, which is the base tutorial when no en row exists", () => {
    expect(pickLocalization(tutorial(), "hi")).toMatchObject({ language: "en", title: "Connect India Post", fellBack: true });
    expect(pickLocalization(tutorial(), "en")).toMatchObject({ language: "en", fellBack: false });
  });

  it("falls back to any published language when English is unusable", () => {
    const t = tutorial({
      youtubeUrl: "not a url",
      localizations: [{ language: "ml", title: "മലയാളം", description: null, youtubeUrl: YT_ML, status: "published" }],
    });
    expect(pickLocalization(t, "ta")).toMatchObject({ language: "ml", fellBack: true });
  });

  it("never picks a draft localization", () => {
    const t = tutorial({
      localizations: [{ language: "ta", title: "draft", description: null, youtubeUrl: YT_TA, status: "draft" }],
    });
    expect(pickLocalization(t, "ta")).toMatchObject({ language: "en", fellBack: true });
  });

  it("returns no video, never a broken embed, when nothing is playable", () => {
    const t = tutorial({ youtubeUrl: "javascript:alert(1)" });
    const picked = pickLocalization(t, "ml");
    expect(picked.video).toBeNull();
    expect(picked.title).toBe("Connect India Post");
  });
});

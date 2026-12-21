const files = ["build_llm.md", "download_files.md"];
const search = document.querySelector("#search");
const message = document.querySelector("#status");
const list = document.querySelector("#list");
const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

async function loadNote(file, md) {
  const response = await fetch("notes/" + file);
  if (!response.ok) throw new Error("Could not load " + file);

  const article = document.createElement("article");
  article.innerHTML = "<details><summary></summary><div></div></details><p></p>";
  const body = article.querySelector("div");
  body.innerHTML = md.render(await response.text());

  const title = body.querySelector("h1");
  article.querySelector("summary").textContent = title?.textContent || file;
  title?.remove();

  const intro = body.querySelector("p")?.textContent || "";
  article.querySelector("details + p").textContent = sentences.segment(intro).containing(0)?.segment || "";
  return article;
}

function filterNotes() {
  const words = search.value.toLowerCase().trim().split(/\s+/);
  let count = 0;
  for (const article of list.children) {
    const text = article.textContent.toLowerCase();
    article.hidden = !words.every(word => text.includes(word));
    if (!article.hidden) count++;
  }
  message.textContent = count ? "Notes shown: " + count : "No matches. Try fewer words.";
}

async function loadNotes() {
  if (!window.markdownit) {
    message.textContent = "Could not load Markdown support. Check your connection and reload.";
    return;
  }
  const md = markdownit();
  if (window.katex && window.texmath) {
    md.use(texmath, { engine: katex, delimiters: "dollars" });
  } else {
    list.before("Math rendering unavailable. Check your connection and reload.");
  }
  const results = await Promise.allSettled(files.map(file => loadNote(file, md)));
  results.forEach((result, i) => {
    if (result.status === "fulfilled") list.append(result.value);
    else list.before("Could not load " + files[i] + ". ");
  });
  if (!list.children.length) {
    message.textContent = "No notes loaded. Open this page through a web server.";
    return;
  }
  search.addEventListener("input", filterNotes);
  filterNotes();
}

loadNotes();

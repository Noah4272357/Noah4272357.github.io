const list = document.querySelector("#papers");

function add(parent, tag, text = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  parent.append(element);
  return element;
}

function showPaper(paper) {
  const article = add(list, "article");
  const title = add(article, "h3");
  const destination = paper.url || paper.arxiv || paper.pdf;
  if (destination) add(title, "a", paper.title).href = destination;
  else title.textContent = paper.title;

  const authors = add(article, "p");
  paper.authors.forEach((name, i) => {
    if (i) authors.append(", ");
    if (name.toLowerCase() === "yichen wang") add(authors, "strong", name);
    else authors.append(name);
  });
  if (paper.venue) add(article, "p", paper.venue).className = "venue";

  const links = add(article, "div");
  links.className = "resources";
  for (const [label, url] of [["PDF", paper.pdf], ["arXiv", paper.arxiv], ["Code", paper.code]]) {
    if (url) add(links, "a", label).href = url;
  }

  if (paper.abstract) {
    const details = add(article, "details");
    add(details, "summary", "Abstract");
    const abstract = add(details, "p", paper.abstract);
    window.renderMathInElement?.(abstract, {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "$", right: "$", display: false }
      ]
    });
  }
}

async function loadPapers() {
  const response = await fetch("papers.json");
  if (!response.ok) throw new Error(response.statusText);
  const papers = await response.json();
  list.textContent = papers.length ? "" : "No papers listed yet.";
  let heading;
  for (const paper of papers.sort((a, b) => (b.year || 0) - (a.year || 0))) {
    const year = paper.year || "Undated";
    if (year !== heading) add(list, "h2", year);
    heading = year;
    showPaper(paper);
  }
}

loadPapers().catch(error => {
  console.error(error);
  list.textContent = "Could not load papers.json. Check the file and open the site through a web server.";
});

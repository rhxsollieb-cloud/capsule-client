const pace = document.querySelector("#pace");
const summary = document.querySelector("#summary");
try {
  const response = await fetch("./data/books.json");
  if (!response.ok) throw new Error("无法读取书单，请重新载入页面。");
  const books = await response.json();
  let remaining = 0;
  for (const { title, pages, read } of books) {
    remaining += pages - read;
    const row = document.createElement("li");
    const bar = document.createElement("progress");
    bar.max = pages;
    bar.value = read;
    bar.setAttribute("aria-label", title);
    const count = document.createElement("span");
    count.textContent = read + " / " + pages + " 页";
    row.append(title, bar, count);
    document.querySelector("#books").append(row);
  }
  function update() {
    document.querySelector("#amount").textContent = pace.value;
    document.querySelector("#days").textContent = Math.ceil(remaining / pace.valueAsNumber);
  }
  pace.addEventListener("input", update);
  update();
  summary.textContent = books.length + " 本书，共剩 " + remaining + " 页。拖动滑块试试不同的阅读速度。";
} catch (error) {
  summary.textContent = error.message;
  pace.disabled = true;
}

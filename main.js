"use strict";
alert("Ê, T DẬY RỒI");
/* =========================================================
   1. CẤU HÌNH VÀ TRẠNG THÁI
   ========================================================= */

const FILES = {
  nom: {
    vocabulary: "TuVungNom.json",
    links: "LienKetNom.json",
    frequency: "TyLeNom.json",
    spelling: "từ lỗi.json"
  },
  viet: {
    vocabulary: "TuVungViet.json",
    links: "LienKetViet.json",
    frequency: "TyLeViet.json"
  }
};

const $ = id => document.getElementById(id);

let direction = "viet-to-nom"; // hoặc "nom-to-viet"
let data = {
  nom: { vocabulary: {}, links: {}, frequency: [], spelling: {} },
  viet: { vocabulary: {}, links: {}, frequency: [], spelling: {} }
};
let loaded = false;
let lastResult = "";

/* =========================================================
   2. HÀM DỮ LIỆU DÙNG CHUNG
   ========================================================= */

async function fetchJSON(filename, optional = false) {
  const response = await fetch(filename + "?v=" + Date.now(), {
    cache: "no-store"
  });
  if (!response.ok) {
    if (optional && response.status === 404) return {};
    throw new Error(`Không tải được ${filename} (HTTP ${response.status})`);
  }
  return response.json();
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null) return [];
  return [value];
}

/*
  Chuẩn hóa dữ liệu ứng viên:
  - ["字", "字"] => ["字", "字"]
  - "字" => ["字"]
  - { candidates: [...] } => [...]
  - { chars: [...] } => [...]
  - { words: [...] } => [...]
  Hỗ trợ các cấu trúc JSON phổ biến mà không sửa tệp gốc.
*/
function getList(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === "string" || typeof value === "number") return [String(value)];
  if (value && typeof value === "object") {
    for (const key of ["candidates", "candidate", "chars", "words", "values", "value", "nom", "viet"]) {
      if (key in value) return getList(value[key]);
    }
  }
  return [];
}

function makeRankMap(list) {
  const map = new Map();
  list.forEach((item, index) => {
    const key = String(item);
    if (!map.has(key)) map.set(key, index);
  });
  return map;
}

function rankList(items, rankMap) {
  return [...items].sort((a, b) => {
    const ra = rankMap.has(a) ? rankMap.get(a) : Number.MAX_SAFE_INTEGER;
    const rb = rankMap.has(b) ? rankMap.get(b) : Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });
}

async function loadAllData() {
  const status = $("status");
  status.className = "";
  status.textContent = "Đang tải 7 tệp dữ liệu...";

  try {
    const [nomVocab, nomLinks, nomFreq, spelling, vietVocab, vietLinks, vietFreq] =
      await Promise.all([
        fetchJSON(FILES.nom.vocabulary),
        fetchJSON(FILES.nom.links),
        fetchJSON(FILES.nom.frequency),
        fetchJSON(FILES.nom.spelling, true),
        fetchJSON(FILES.viet.vocabulary),
        fetchJSON(FILES.viet.links),
        fetchJSON(FILES.viet.frequency)
      ]);

    data.nom = {
      vocabulary: asObject(nomVocab),
      links: asObject(nomLinks),
      frequency: Array.isArray(nomFreq) ? nomFreq : Object.keys(asObject(nomFreq)),
      spelling: asObject(spelling)
    };
    data.viet = {
      vocabulary: asObject(vietVocab),
      links: asObject(vietLinks),
      frequency: Array.isArray(vietFreq) ? vietFreq : Object.keys(asObject(vietFreq)),
      spelling: {}
    };

    data.nom.rank = makeRankMap(data.nom.frequency);
    data.viet.rank = makeRankMap(data.viet.frequency);

    loaded = true;
    status.className = "success";
    status.textContent =
      `Đã tải dữ liệu. Quốc ngữ → Nôm: ${Object.keys(data.nom.vocabulary).length} mục từ; ` +
      `Nôm → Quốc ngữ: ${Object.keys(data.viet.vocabulary).length} mục từ.`;
    translateIfPossible();
  } catch (error) {
    loaded = false;
    status.className = "error";
    status.textContent = error.message + ". Hãy kiểm tra tên tệp và chạy bằng máy chủ local.";
    console.error(error);
  }
}

/* =========================================================
   3. QUỐC NGỮ → CHỮ NÔM
   Giữ nguyên cơ chế 3 lớp: từ vựng, ngữ cảnh, tần suất.
   ========================================================= */

function normalizeVietnameseWord(word) {
  let result = word.normalize("NFC").toLocaleLowerCase("vi");
  if (Object.prototype.hasOwnProperty.call(data.nom.spelling, result)) {
    const corrected = data.nom.spelling[result];
    result = typeof corrected === "string" ? corrected : getList(corrected)[0] || result;
  }
  return result;
}

function tokenizeVietnamese(text) {
  return text.match(/\s+|[\p{L}\p{M}]+|[^\s\p{L}\p{M}]+/gu) || [];
}

function getNomCandidates(word) {
  const key = normalizeVietnameseWord(word);
  if (!Object.prototype.hasOwnProperty.call(data.nom.vocabulary, key)) return null;
  const list = [...new Set(getList(data.nom.vocabulary[key]))];
  return list.length ? list : null;
}

function getLeftConstraint(previousCandidates, currentCandidates, linkData) {
  if (!previousCandidates || !currentCandidates) return { available: false, allowed: new Set() };
  const allowed = new Set();
  for (const previous of previousCandidates) {
    const next = getList(linkData[previous]);
    for (const current of currentCandidates) {
      if (next.includes(current)) allowed.add(current);
    }
  }
  return { available: allowed.size > 0, allowed };
}

function getRightConstraint(currentCandidates, nextCandidates, linkData) {
  if (!currentCandidates || !nextCandidates) return { available: false, allowed: new Set() };
  const allowed = new Set();
  for (const current of currentCandidates) {
    const next = getList(linkData[current]);
    if (next.some(item => nextCandidates.includes(item))) allowed.add(current);
  }
  return { available: allowed.size > 0, allowed };
}

function translateVietToNom(text) {
  const parts = tokenizeVietnamese(text);
  const candidates = parts.map(part =>
    /^[\p{L}\p{M}]+$/u.test(part) ? getNomCandidates(part) : null
  );
  const results = new Array(parts.length);
  let unknownCount = 0;
  let conflictCount = 0;

  for (let i = 0; i < parts.length; i++) {
    const base = candidates[i];

    if (!base) {
      if (/^[\p{L}\p{M}]+$/u.test(parts[i])) {
        results[i] = parts[i] + " ";
        unknownCount++;
      } else {
        results[i] = parts[i];
      }
      continue;
    }

    if (i > 0 && results[i - 1]?.endsWith(" ") && candidates[i - 1] === null) {
      results[i - 1] = results[i - 1].slice(0, -1);
    }

    let pi = i - 1;
    while (pi >= 0 && /^\s+$/u.test(parts[pi])) pi--;
    let ni = i + 1;
    while (ni < parts.length && /^\s+$/u.test(parts[ni])) ni++;

    const previous = pi >= 0 ? candidates[pi] : null;
    const next = ni < parts.length ? candidates[ni] : null;

    const left = getLeftConstraint(previous, base, data.nom.links);
    const right = getRightConstraint(base, next, data.nom.links);

    let filtered = [...base];
    if (left.available) filtered = filtered.filter(item => left.allowed.has(item));
    if (right.available) filtered = filtered.filter(item => right.allowed.has(item));

    if (!filtered.length) {
      filtered = [...base];
      conflictCount++;
    }

    if ($("useFrequency").checked) {
      filtered = rankList(filtered, data.nom.rank);
      results[i] = filtered[0];
    } else {
      results[i] = filtered.length > 1 ? "【" + filtered.join("/") + "】" : filtered[0];
    }
  }

  return {
    text: postProcessNom(results.join("").replace(/[^\S\n]+/gu, " ")),
    unknownCount,
    conflictCount
  };
}

function postProcessNom(text) {
  const punctuation = {
    "!": "！", "(": "（", ")": "）", "[": "【", "]": "】",
    "\\": "、", ";": "；", ":": "：", '"': "“", "'": "‘",
    ",": "，", ".": "。", "?": "？", "<": "《", ">": "》"
  };
  return [...text].map(char => punctuation[char] ?? char).join("")
    .replace(/[ \t]+/gu, "");
}

/* =========================================================
   4. CHỮ NÔM → QUỐC NGỮ
   Tra từng ký tự Hán/Nôm bằng TuVungViet.json.
   Liên kết và tần suất được dùng để chọn ứng viên nếu có.
   ========================================================= */

function tokenizeNom(text) {
  return text.normalize("NFC").match(
    /\r\n|\n|\r|[ \t]+|\p{Script=Han}[\p{M}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]*|[\p{L}\p{M}\p{N}]+|[^\s\p{L}\p{N}]/gu
  ) || [];
}

function normalizeNomKey(token) {
  return token.normalize("NFC");
}

function getVietCandidates(token) {
  const key = normalizeNomKey(token);
  if (!Object.prototype.hasOwnProperty.call(data.viet.vocabulary, key)) return null;
  const list = [...new Set(getList(data.viet.vocabulary[key]))];
  return list.length ? list : null;
}

function reversePunctuation(token) {
  const map = {
    "！": "!", "（": "(", "）": ")", "【": "[", "】": "]",
    "、": "\\", "；": ";", "：": ":", "“": '"', "”": '"',
    "‘": "'", "’": "'", "，": ",", "。": ".", "？": "?",
    "《": "<", "》": ">"
  };
  return map[token] ?? token;
}

function chooseReverseCandidate(base, previous, next) {
  if (!base || base.length === 1) return base?.[0] ?? null;

  let filtered = [...base];

  // LienKetViet được hiểu theo dạng khóa ứng viên trước -> danh sách từ có thể đứng sau.
  if (previous?.length) {
    const allowed = new Set();
    for (const prev of previous) {
      for (const item of getList(data.viet.links[prev])) allowed.add(item);
    }
    const matched = filtered.filter(item => allowed.has(item));
    if (matched.length) filtered = matched;
  }

  if (next?.length) {
    const allowed = new Set();
    for (const current of filtered) {
      for (const item of getList(data.viet.links[current])) allowed.add(item);
    }
    const matched = filtered.filter(item => next.some(n => allowed.has(n)));
    if (matched.length) filtered = matched;
  }

  if ($("useFrequency").checked) {
    return rankList(filtered, data.viet.rank)[0];
  }
  return filtered.length === 1 ? filtered[0] : "【" + filtered.join("/") + "】";
}

function capitalizeSentence(text) {
  let sentenceStart = true;
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    if (sentenceStart && /[\p{L}]/u.test(chars[i])) {
      chars[i] = chars[i].toLocaleUpperCase("vi");
      sentenceStart = false;
    }
    if (/[.!?。！？\n]/u.test(chars[i])) sentenceStart = true;
  }
  return chars.join("");
}

function translateNomToViet(text) {
  const parts = tokenizeNom(text);
  const candidates = parts.map(part => {
    if (/^\p{Script=Han}/u.test(part)) return getVietCandidates(part);
    return null;
  });
  const output = [];
  let unknownCount = 0;
  let previousCandidates = null;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];

    if (/^\s+$/u.test(part)) {
      // Không giữ khoảng trắng nguồn giữa các chữ Hán; sẽ tạo khoảng trắng giữa từ dịch.
      if (part.includes("\n")) output.push("\n");
      continue;
    }

    if (!/^\p{Script=Han}/u.test(part)) {
      output.push(reversePunctuation(part));
      if (/[.!?。！？]/u.test(part)) previousCandidates = null;
      continue;
    }

    const base = candidates[i];
    if (!base) {
      output.push(part);
      unknownCount++;
      previousCandidates = null;
      continue;
    }

    let nextCandidates = null;
    for (let j = i + 1; j < parts.length; j++) {
      if (/^\s+$/u.test(parts[j])) continue;
      if (/^\p{Script=Han}/u.test(parts[j])) nextCandidates = candidates[j];
      break;
    }

    const chosen = chooseReverseCandidate(base, previousCandidates, nextCandidates);
    if (output.length && output[output.length - 1] !== "\n" &&
        !/[（(\[“‘]$/u.test(output[output.length - 1])) {
      output.push(" ");
    }
    output.push(chosen);
    previousCandidates = [chosen];
  }

  const result = capitalizeSentence(output.join(""))
    .replace(/[ \t]+([,.;:!?])/gu, "$1")
    .replace(/([（(\[“‘])\s+/gu, "$1")
    .replace(/\s+([）)\]”’])/gu, "$1");

  return { text: result, unknownCount, conflictCount: 0 };
}

/* =========================================================
   5. GIAO DIỆN VÀ ĐỔI CHIỀU
   ========================================================= */

function isReverse() {
  return direction === "nom-to-viet";
}

function updateDirectionUI() {
  const reverse = isReverse();
  $("sourceLanguage").textContent = reverse ? "Chữ Nôm" : "Quốc ngữ";
  $("targetLanguage").textContent = reverse ? "Quốc ngữ" : "Chữ Nôm";
  $("inputHeading").textContent = reverse ? "Văn bản Chữ Nôm" : "Văn bản Quốc ngữ";
  $("outputHeading").textContent = reverse ? "Kết quả Quốc ngữ" : "Kết quả Chữ Nôm";
  $("input").placeholder = reverse ? "Nhập hoặc dán văn bản Chữ Nôm..." : "Nhập hoặc dán văn bản Quốc ngữ...";
  $("frequencyOption").hidden = false;
  $("status").className = "";
}

function runTranslation() {
  if (!loaded) {
    $("status").className = "error";
    $("status").textContent = "Dữ liệu chưa tải xong hoặc có lỗi tải dữ liệu.";
    return;
  }

  const source = $("input").value;
  if (!source.trim()) {
    $("output").textContent = "";
    lastResult = "";
    $("status").textContent = "Hãy nhập văn bản cần dịch.";
    return;
  }

  const result = isReverse()
    ? translateNomToViet(source)
    : translateVietToNom(source);

  $("output").textContent = result.text;
  lastResult = result.text;
  $("status").className = "success";
  $("status").textContent =
    `Hoàn thành · Không nhận diện: ${result.unknownCount}` +
    (result.conflictCount ? ` · Xung đột ngữ cảnh: ${result.conflictCount}` : "");
}

function translateIfPossible() {
  if (loaded && $("input").value.trim()) runTranslation();
}

function swapDirection() {
  const translatedText = $("output").textContent;
  direction = isReverse() ? "viet-to-nom" : "nom-to-viet";
  updateDirectionUI();

  // Chuyển bản dịch hiện tại sang ô đầu vào của chiều dịch mới.
  $("input").value = translatedText;
  $("output").textContent = "";
  lastResult = "";

  if (translatedText.trim()) {
    runTranslation();
  } else {
    $("status").textContent = "Đã đổi chiều dịch. Nhập văn bản để tiếp tục.";
  }
}

$("swapDirection").addEventListener("click", swapDirection);
$("input").addEventListener("input", () => {
  if (!loaded) return;
  clearTimeout(window.translationTimer);
  window.translationTimer = setTimeout(runTranslation, 350);
});
$("useFrequency").addEventListener("change", translateIfPossible);

$("clearButton").addEventListener("click", () => {
  $("input").value = "";
  $("output").textContent = "";
  lastResult = "";
  $("status").textContent = "Đã xóa văn bản.";
  $("input").focus();
});

$("copyButton").addEventListener("click", async () => {
  const text = $("output").textContent;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    $("copyButton").textContent = "Đã sao chép";
    setTimeout(() => $("copyButton").textContent = "Sao chép", 1400);
  } catch (error) {
    $("status").className = "error";
    $("status").textContent = "Không thể sao chép tự động. Hãy chọn và sao chép văn bản.";
  }
});

updateDirectionUI();
loadAllData();

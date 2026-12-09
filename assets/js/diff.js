function splitLines(text) {
  if (!text) return []
  return String(text).replace(/\r\n/g, "\n").split("\n")
}

export function lineDiff(oldText, newText) {
  const before = splitLines(oldText)
  const after = splitLines(newText)
  if (before.length * after.length > 1000000) {
    return [
      ...before.map((text, index) => ({ type: "remove", oldLine: index + 1, newLine: null, text })),
      ...after.map((text, index) => ({ type: "add", oldLine: null, newLine: index + 1, text })),
    ]
  }

  const table = Array.from({ length: before.length + 1 }, () => new Array(after.length + 1).fill(0))
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i][j] = before[i] === after[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }

  const changes = []
  let i = 0
  let j = 0
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      changes.push({ type: "same", oldLine: i + 1, newLine: j + 1, text: before[i] })
      i += 1
      j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      changes.push({ type: "remove", oldLine: i + 1, newLine: null, text: before[i] })
      i += 1
    } else {
      changes.push({ type: "add", oldLine: null, newLine: j + 1, text: after[j] })
      j += 1
    }
  }
  while (i < before.length) {
    changes.push({ type: "remove", oldLine: i + 1, newLine: null, text: before[i] })
    i += 1
  }
  while (j < after.length) {
    changes.push({ type: "add", oldLine: null, newLine: j + 1, text: after[j] })
    j += 1
  }
  return changes
}

export function diffSummary(changes) {
  return {
    added: changes.filter((change) => change.type === "add").length,
    removed: changes.filter((change) => change.type === "remove").length,
  }
}

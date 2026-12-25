export const SEASONAL_STORAGE_KEY = "iteration-new-year-theme"

export function isNewYearSeason(date = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false
  const month = date.getMonth()
  const day = date.getDate()
  return (month === 11 && day >= 20) || (month === 0 && day <= 10)
}

export function seasonToggleLabel(enabled) {
  return enabled ? "❄ Выключить новогоднюю тему" : "❄ Включить новогоднюю тему"
}

function normalizeText(value) {
  return String(value ?? "").replace(/\s+/g, "");
}

export function parseLocalOrderTime(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(
    String(value ?? "").trim()
  );

  if (!match) {
    return Number.NaN;
  }

  return new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6])
  ).getTime();
}

export function orderRecords(payload) {
  const candidates = [
    payload?.data?.records,
    payload?.records,
    payload?.data?.list,
    payload?.list
  ];

  return candidates.find(Array.isArray) ?? [];
}

export function findMatchingPersonalOrder(payload, expected) {
  const targetDate = String(expected?.targetDate ?? "");
  const sportName = normalizeText(expected?.sportName);
  const venueName = normalizeText(expected?.venueName);
  const courtText = normalizeText(expected?.courtText);
  const slot = normalizeText(expected?.slot);
  const earliestCreatedAt = Number(expected?.attemptStartedAt ?? 0) -
    Math.max(0, Number(expected?.clockSkewMs ?? 10000));
  const inactiveStates = new Set(
    (expected?.inactiveStates ?? ["7", "8"]).map(String)
  );

  return orderRecords(payload)
    .filter((record) => {
      if (targetDate && String(record?.scDate ?? "") !== targetDate) {
        return false;
      }

      if (sportName && !normalizeText(record?.venname).includes(sportName)) {
        return false;
      }

      if (venueName && !normalizeText(record?.venuename).includes(venueName)) {
        return false;
      }

      const spaceInfo = normalizeText(record?.spaceInfo);

      if (courtText && !spaceInfo.includes(courtText)) {
        return false;
      }

      if (slot && !spaceInfo.includes(slot)) {
        return false;
      }

      if (
        record?.cancelOrder === true ||
        inactiveStates.has(String(record?.orderstateid ?? ""))
      ) {
        return false;
      }

      const createdAt = parseLocalOrderTime(record?.ordercreatement);
      return !Number.isFinite(createdAt) ||
        !earliestCreatedAt ||
        createdAt >= earliestCreatedAt;
    })
    .sort((left, right) =>
      parseLocalOrderTime(right?.ordercreatement) -
      parseLocalOrderTime(left?.ordercreatement)
    )[0] ?? null;
}

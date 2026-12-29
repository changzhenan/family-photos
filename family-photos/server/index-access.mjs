// Generated indexes belong to exactly one Nextcloud instance and user.
// Old databases without ownership metadata require an explicit local opt-in.
export function canReadIndex(db, config) {
  if (!config.indexUser) return false;
  const owned = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='album_owner'").get();
  if (!owned) return config.legacyIndexUser === config.indexUser;
  const owner = db.prepare("SELECT server, user_id FROM album_owner").get();
  return owner?.server === config.ncUrl && owner.user_id === config.indexUser;
}

export const indexDenied = { available: false, reason: "index_not_found" };

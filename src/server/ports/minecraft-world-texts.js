// What a private world's manager says to its players in the game (tools/minecraft/worlds.mjs): a line of the chat, or the
// reason a world closes on them. In French or English: the client's language when its player asked for the world.
const TEXTS = {
  fr: {
    restart: 'Orthros redémarre dans %s secondes. Votre monde va être enregistré et fermé : vous pourrez le rouvrir dans une minute.',
    restarted: 'Orthros redémarre. Votre monde est enregistré : vous pourrez le rouvrir dans une minute.',
    space80: 'Vos mondes occupent %s sur les %s de votre compte. Supprimer un monde libère de la place.',
    space100: 'Vos mondes remplissent la place de votre compte (%s sur %s). Vous pouvez continuer à jouer un moment, mais pas créer de monde : supprimez-en un pour libérer de la place.',
    space140: 'Vos mondes dépassent la place de votre compte (%s sur %s). Ce monde sera enregistré et fermé s’il grandit encore : évitez d’explorer de nouvelles terres.',
    quota: 'Vos mondes dépassent la place de votre compte (%s sur %s). Ce monde est enregistré : vous pourrez le rouvrir, mais supprimez un monde pour pouvoir explorer de nouvelles terres.',
    restore: 'Une sauvegarde de ce monde est remise en place : vous pourrez le rouvrir dans quelques minutes.',
    size: ['Mo', 'Go', ','],
  },
  en: {
    restart: 'Orthros restarts in %s seconds. Your world will be saved and closed: you can open it again in a minute.',
    restarted: 'Orthros restarts. Your world is saved: you can open it again in a minute.',
    space80: 'Your worlds take %s of the %s of your account. Deleting a world frees space.',
    space100: 'Your worlds fill the space of your account (%s of %s). You can go on playing for a while, but not create a world: delete one to free space.',
    space140: 'Your worlds are over the space of your account (%s of %s). This world will be saved and closed if it grows further: do not explore new land.',
    quota: 'Your worlds are over the space of your account (%s of %s). This world is saved: you can open it again, but delete a world to be able to explore new land.',
    restore: 'A backup of this world is being put back: you can open it again in a few minutes.',
    size: ['MB', 'GB', '.'],
  },
};
/** The language of a client's option (`fr_fr`) or of a browser's Accept-Language: French, else English. */
export const worldLanguage = (tag) => (/^fr\b|^fr_/i.test(String(tag ?? '')) ? 'fr' : 'en');
const size = (bytes, [mega, giga, point]) => (bytes < 1000 * 1048576 ? `${Math.round(bytes / 1048576)} ${mega}` : `${(bytes / 1073741824).toFixed(1).replace('.', point)} ${giga}`);
/** Text `key` in `language`, its %s the `values` in order (`{ bytes }`: a size). */
export function worldText(language, key, ...values) {
  const t = TEXTS[language] ?? TEXTS.en;
  return t[key].replace(/%s/g, () => { const v = values.shift(); return typeof v === 'object' ? size(v.bytes, t.size) : String(v); });
}

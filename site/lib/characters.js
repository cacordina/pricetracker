// Noms français des personnages : la recherche « Rosemary » trouve les cartes « Marnie », et « Marnie's Purrloin » s'appelle
// « Chacripan de Rosemary » (scripts/lib/names.mjs).
// Seulement les noms vérifiés (Poképédia, WikiDex, Bulbapedia) et différents du nom anglais ; un personnage absent
// reste trouvé par son nom anglais.
const FRENCH = {
  // Kanto, Johto
  Bill: 'Léo', Blaine: 'Auguste', Brock: 'Pierre', Bruno: 'Aldo', Copycat: 'Copieuse', Lance: 'Peter', Lorelei: 'Olga',
  'Lt. Surge': 'Major Bob', Misty: 'Ondine', Sabrina: 'Morgane', 'Professor Oak': 'Professeur Chen',
  Bugsy: 'Hector', Clair: 'Sandra', Ethan: 'Luth', Falkner: 'Albert', Janine: 'Jeannine', Karen: 'Marion', Morty: 'Mortimer',
  Pryce: 'Frédo', Whitney: 'Blanche', Will: 'Clément', 'Professor Elm': 'Professeur Orme',
  // Hoenn, Sinnoh
  Archie: 'Arthur', Brawly: 'Bastien', Brigette: 'Juliette', Flannery: 'Adriane', 'Hex Maniac': 'Mystimaniac', Lisia: 'Atalante',
  Maxie: 'Max', Phoebe: 'Spectra', Sidney: 'Damien', Steven: 'Pierre Rochard', 'Tate & Liza': 'Lévy & Tatia', Wallace: 'Marc',
  Wally: 'Timmy', Wattson: 'Voltère', Winona: 'Alizée', Zinnia: 'Amaryllis', 'Professor Birch': 'Professeur Seko',
  Adaman: 'Adamantin', Byron: 'Charles', Candice: 'Gladys', Cheryl: 'Sara', 'Crasher Wake': 'Lovis', Cyrus: 'Hélio', Fantina: 'Kiméra',
  Gardenia: 'Flo', Irida: 'Nacchara', Maylene: 'Mélina', Palmer: 'Koner', Roark: 'Pierrick', Volkner: 'Tanguy', Volo: 'Percupio',
  'Professor Rowan': 'Professeur Sorbier',
  // Unys, Kalos
  Caitlin: 'Percila', Cheren: 'Tcheren', Clay: 'Bardane', Colress: 'Nikolaï', Elesa: 'Inezia', Ghetsis: 'Ghetis', Grimsley: 'Pieris',
  Roxie: 'Strykna', Skyla: 'Carolina', 'Professor Juniper': 'Professeure Keteleeria',
  Bonnie: 'Clem', Clemont: 'Lem', Diantha: 'Dianthéa', Korrina: 'Cornélia', Shauna: 'Sannah', Xerosic: 'Xanthin',
  'Professor Sycamore': 'Professeur Platane',
  // Alola, Galar
  Acerola: 'Margie', Faba: 'Saubohne', Gladion: 'Gladio', Hala: 'Pectorius', Hapu: 'Paulie', Hau: 'Tili', Ilima: 'Althéo',
  Lana: 'Néphie', Lillie: 'Lilie', Lusamine: 'Elsa-Mina', Mallow: 'Barbara', Mina: 'Oléa', Olivia: 'Alyxia', Plumeria: 'Apocyne',
  Sophocles: 'Chrys', 'Professor Kukui': 'Professeur Euphorbe',
  Allister: 'Alistair', Avery: 'Saturnin', Bea: 'Faïza', Bede: 'Travis', Hop: 'Nabil', Klara: 'Sophora', Leon: 'Tarak', Marnie: 'Rosemary',
  Melony: 'Lona', Milo: 'Percy', Nessa: 'Donna', Piers: 'Peterson', Raihan: 'Roy', Sonia: 'Sonya',
  // Paldea
  Arven: 'Pepper', Carmine: 'Roseille', Drayton: 'Irido', Geeta: 'Alisma', Hassel: 'Hassa', Iono: 'Mashynn', Kieran: 'Kassis',
  Larry: 'Okuba', Nemona: 'Menzi', Penny: 'Pania', Rika: 'Cayenn', Ryme: 'Laïm',
};

const NAMES = new RegExp(`(?<![\\p{L}\\p{N}])(?:${Object.keys(FRENCH).map((n) => n.replace('.', '\\.')).join('|')})(?![\\p{L}\\p{N}])`, 'gu');

/** Noms français des personnages cités dans un nom anglais de carte (« Mallow & Lana » → « Barbara Néphie »), ou ''. */
export const frenchCharacters = (name) => (name.match(NAMES) ?? []).map((en) => FRENCH[en]).join(' ');

/** Remplace les personnages connus par leur nom français : « Misty » → « Ondine » ; les autres mots ne changent pas. */
export const translateCharacters = (name) => name.replace(NAMES, (en) => FRENCH[en]);

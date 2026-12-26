import Foundation

/// What to call each active shoe out loud. Two pairs of one model share a name, so each gets its main
/// color ("Blue Pegasus 41"), and the shared name on its own stands for the group, which Siri then
/// asks about.
nonisolated struct ShoeNaming {
    struct Name: Hashable {
        /// A shoe's ID, or `group:` and the shared name.
        let id: String
        let title: String
        /// Other ways to say it.
        let synonyms: [String]
        let shoes: [Shoe]
    }

    /// Every active shoe in rotation order, then the names several of them share.
    let names: [Name]
    private let active: [Shoe]

    static let groupPrefix = "group:"

    init(_ shoes: [Shoe], mileage: (Shoe) -> String) {
        let active = shoes.filter { !$0.retired }
        self.active = active
        /// The shoes a shoe's plain name means: other pairs of the model, or, for one with only a
        /// brand, every shoe of that brand.
        var groups = active.reduce(into: [String: [Shoe]]()) { groups, shoe in
            groups[shoe.displayName.lowercased()] = ShoeMatcher.matches(for: shoe.displayName, in: active)
        }

        /// Phrases that would mean another shoe, or several, are left out of the synonyms.
        func means(_ shoe: Shoe, _ phrase: String) -> Bool {
            ShoeMatcher.matches(for: phrase, in: active).map(\.id) == [shoe.id]
        }

        var names = active.map { shoe -> Name in
            let siblings = (groups[shoe.displayName.lowercased()] ?? []).filter { $0.id != shoe.id }
            let ownColor = shoe.mainColors.first { color in !siblings.contains { $0.mainColors.contains(color) } }
            let title = if siblings.isEmpty {
                shoe.displayName
            } else if let ownColor {
                "\(ownColor.capitalized) \(shoe.displayName)"
            } else {
                "\(shoe.displayName), \(mileage(shoe))"
            }
            let bases = Self.bases(shoe)
            let spoken = (siblings.isEmpty ? bases : []) + shoe.allColors.flatMap { color in bases.map { "\(color) \($0)" } }
            return Name(id: shoe.id, title: title, synonyms: Self.unique(spoken, except: title).filter { means(shoe, $0) }, shoes: [shoe])
        }
        for shoe in active {
            let key = shoe.displayName.lowercased()
            guard let group = groups.removeValue(forKey: key), group.count > 1 else { continue }
            // "Pegasus" is only the group's when no other shoe is one too.
            let spoken = Self.bases(shoe).filter { Set(ShoeMatcher.matches(for: $0, in: active)) == Set(group) }
            names.append(Name(
                id: Self.groupPrefix + key, title: shoe.displayName,
                synonyms: Self.unique(spoken, except: shoe.displayName), shoes: group
            ))
        }
        self.names = names
    }

    /// The shoe or group with an ID. A saved shortcut can outlive the group: what is left of it counts.
    func name(id: String) -> Name? {
        if let name = names.first(where: { $0.id == id }) { return name }
        guard id.hasPrefix(Self.groupPrefix) else { return nil }
        let key = id.dropFirst(Self.groupPrefix.count)
        return names.first { $0.shoes[0].displayName.lowercased() == key }
    }

    func title(of shoe: Shoe) -> String {
        names.first { $0.id == shoe.id }?.title ?? shoe.displayName
    }

    /// The shoes someone may mean, best first.
    func matches(for spoken: String) -> [Name] {
        ShoeMatcher.matches(for: spoken, in: active).compactMap { shoe in names.first { $0.id == shoe.id } }
    }

    /// "Pegasus 41", "Pegasus", "Nike Pegasus 41", "Nike Pegasus", "Nike", "Nikes".
    private static func bases(_ shoe: Shoe) -> [String] {
        let name = shoe.name.nonEmpty
        let short = name.flatMap { name in
            let words = name.split(separator: " ")
            return words.count > 1 && words.last!.allSatisfy(\.isNumber) ? words.dropLast().joined(separator: " ") : nil
        }
        let models = [name, short].compactMap(\.self)
        guard let brand = shoe.brand?.nonEmpty else { return models }
        return models + models.map { "\(brand) \($0)" } + [brand, brand.lowercased().hasSuffix("s") ? brand : "\(brand)s"]
    }

    private static func unique(_ phrases: [String], except title: String) -> [String] {
        var seen: Set<String> = [title.lowercased()]
        return phrases.filter { seen.insert($0.lowercased()).inserted }
    }
}

/// Finds the shoe someone meant by a spoken name.
nonisolated enum ShoeMatcher {
    /// Every shoe that fits best: the exact name, else one containing all the words, else some of them.
    /// Colors ("my blue Pegasus") then narrow that down, by each shoe's main color first.
    static func matches(for spoken: String, in shoes: [Shoe]) -> [Shoe] {
        let candidates = shoes.map { shoe in
            (shoe: shoe, name: words(shoe.name), all: words("\(shoe.brand ?? "") \(shoe.name)"))
        }
        let known = Set(candidates.flatMap(\.all))
        let wanted = words(spoken).filter { !["my", "the", "a", "pair", "shoe", "one"].contains($0) }
        // A color that is part of a name, like "Blue ones", counts as a name.
        let colors = wanted.filter { !known.contains($0) }.compactMap(ShoeColor.canonical)
        let named = wanted.filter { known.contains($0) || ShoeColor.canonical($0) == nil }

        let byName: [Shoe]
        if named.isEmpty {
            byName = colors.isEmpty ? [] : shoes
        } else {
            // A brand alone is no exact name, even for a shoe with nothing else to go by.
            let exact = candidates.filter { !$0.name.isEmpty && ($0.name == named || $0.all == named) }
            let full = candidates.filter { Set($0.all).isSuperset(of: named) }
            let scored = candidates.map { ($0.shoe, Set($0.all).intersection(named).count) }
            let best = scored.map(\.1).max() ?? 0
            byName = if !exact.isEmpty {
                exact.map(\.shoe)
            } else if !full.isEmpty {
                full.map(\.shoe)
            } else {
                best == 0 ? [] : scored.filter { $0.1 == best }.map(\.0)
            }
        }
        guard !colors.isEmpty else { return byName }

        let main = byName.filter { shoe in colors.allSatisfy(shoe.mainColors.contains) }
        if !main.isEmpty { return main }
        let mentioned = byName.filter { shoe in
            colors.allSatisfy(shoe.allColors.contains)
        }
        // No shoe has that color: with a name, ask among those; with nothing else to go on, give up.
        return !mentioned.isEmpty ? mentioned : named.isEmpty ? [] : byName
    }

    /// Lower-case words, with plurals ("Nikes") made singular the same way in names and in speech.
    static func words(_ text: String) -> [String] {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .split { !$0.isLetter && !$0.isNumber }
            .map { $0.count > 3 && $0.hasSuffix("s") ? String($0.dropLast()) : String($0) }
    }
}

nonisolated enum ShoeColor {
    private static let aliases = [
        "black": "black", "white": "white", "gray": "gray", "grey": "gray", "silver": "gray",
        "tan": "tan", "beige": "tan", "cream": "tan", "sand": "tan", "brown": "brown",
        "red": "red", "maroon": "red", "burgundy": "red", "orange": "orange", "coral": "orange",
        "yellow": "yellow", "volt": "yellow", "gold": "yellow", "green": "green", "lime": "green",
        "teal": "teal", "turquoise": "teal", "aqua": "teal", "blue": "blue", "navy": "blue",
        "purple": "purple", "violet": "purple", "lilac": "purple", "pink": "pink",
    ]

    /// "grey" → "gray"; nil when a word isn't a color.
    static func canonical(_ word: String) -> String? { aliases[word.lowercased()] }

    /// What people call a color, and whether it is vivid rather than a neutral.
    static func name(of hex: UInt32) -> (name: String, isVivid: Bool) {
        let rgb = ShoeAccent.channels(hex).map { $0 / 255 }
        let high = rgb.max()!, low = rgb.min()!, chroma = high - low, lightness = (high + low) / 2
        guard chroma >= 0.05, lightness > 0.08 else {
            return (lightness < 0.2 ? "black" : lightness > 0.85 ? "white" : "gray", false)
        }
        let sector = if high == rgb[0] {
            (rgb[1] - rgb[2]) / chroma
        } else if high == rgb[1] {
            2 + (rgb[2] - rgb[0]) / chroma
        } else {
            4 + (rgb[0] - rgb[1]) / chroma
        }
        let hue = (sector * 60 + 360).truncatingRemainder(dividingBy: 360)
        if chroma < 0.2 {
            if lightness < 0.2 { return ("black", false) }
            if lightness > 0.9 { return ("white", false) }
            return ((15..<70).contains(hue) ? (lightness > 0.45 ? "tan" : "brown") : "gray", false)
        }
        let name = switch hue {
        case ..<15: "red"
        case ..<45: lightness < 0.35 ? "brown" : "orange"
        case ..<70: "yellow"
        case ..<165: "green"
        case ..<195: "teal"
        case ..<255: "blue"
        case ..<290: "purple"
        case ..<345: "pink"
        default: "red"
        }
        return (name, true)
    }
}

nonisolated extension Shoe {
    /// The colors someone would call this shoe by, best first: a vivid accent, then the first color in
    /// its notes, then a neutral accent.
    var mainColors: [String] {
        let accent = accentHex.map(ShoeColor.name)
        let noted = ShoeMatcher.words(notes ?? "").lazy.compactMap(ShoeColor.canonical).first
        var colors: [String] = []
        if let accent, accent.isVivid { colors.append(accent.name) }
        if let noted { colors.append(noted) }
        if let accent, !accent.isVivid { colors.append(accent.name) }
        return colors.reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
    }

    /// Its main colors, then the others its notes mention.
    var allColors: [String] {
        (mainColors + ShoeMatcher.words(notes ?? "").compactMap(ShoeColor.canonical))
            .reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
    }
}

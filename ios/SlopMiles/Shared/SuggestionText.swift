import Foundation

/// Suggestion chips that add a phrase to a free-text field, and take it out again.
nonisolated enum SuggestionText {
    private static let separators: Set<Character> = [",", ".", ";"]

    static func contains(_ phrase: String, in text: String?) -> Bool {
        range(of: phrase, in: text ?? "") != nil
    }

    static func toggle(_ phrase: String, in text: String?, separator: String) -> String {
        contains(phrase, in: text) ? remove(phrase, from: text) : append(phrase, to: text, separator: separator)
    }

    /// Adds `phrase` after whatever the athlete already wrote.
    static func append(_ phrase: String, to text: String?, separator: String) -> String {
        guard !contains(phrase, in: text) else { return text ?? "" }
        let current = strippingTrailingSeparators(text ?? "")
        return current.isEmpty ? phrase : current + separator + phrase
    }

    /// Takes `phrase` out, with the separator that joined it, leaving the athlete's own words.
    static func remove(_ phrase: String, from text: String?) -> String {
        var text = text ?? ""
        while let range = range(of: phrase, in: text) {
            text = join(String(text[..<range.lowerBound]), String(text[range.upperBound...]))
        }
        return text
    }

    /// Where `phrase` is, to the end of its word so "Barbells" doesn't leave an "s" behind.
    private static func range(of phrase: String, in text: String) -> Range<String.Index>? {
        guard !phrase.isEmpty,
              let match = text.range(of: phrase, options: .caseInsensitive, locale: .current) else { return nil }
        let end = text[match.upperBound...].firstIndex { !$0.isLetter } ?? text.endIndex
        return match.lowerBound..<end
    }

    /// Closes the gap between the text before and after a removed phrase.
    private static func join(_ before: String, _ after: String) -> String {
        let head = trimmingEnd(before) { $0.isWhitespace }
        let tail = after.drop { $0.isWhitespace }
        let rest = String(tail.drop { separators.contains($0) || $0.isWhitespace })
        if head.isEmpty { return rest }
        if rest.isEmpty { return strippingTrailingSeparators(head) + (tail.first == "." ? "." : "") }
        if let first = tail.first, separators.contains(first), let last = head.last, !separators.contains(last) {
            return head + tail
        }
        let gap = before.dropFirst(head.count) + after.prefix { separators.contains($0) || $0.isWhitespace }
        return head + (gap.contains(where: \.isNewline) ? "\n" : " ") + rest
    }

    private static func strippingTrailingSeparators(_ text: String) -> String {
        trimmingEnd(text) { separators.contains($0) || $0.isWhitespace }
    }

    private static func trimmingEnd(_ text: String, while drop: (Character) -> Bool) -> String {
        guard let last = text.lastIndex(where: { !drop($0) }) else { return "" }
        return String(text[...last])
    }
}

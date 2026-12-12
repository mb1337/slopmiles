import SwiftUI

/// A small block-level Markdown parser for coach output: headings, lists, quotes, code fences,
/// tables, rules and paragraphs. Inline styling is left to `AttributedString(markdown:)`.
nonisolated enum MarkdownBlock: Hashable, Sendable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case listItem(marker: ListMarker, indent: Int, text: String)
    case quote(String)
    case code(String)
    case table(header: [String], rows: [[String]])
    case rule

    enum ListMarker: Hashable, Sendable {
        case bullet
        case number(String)
        case task(done: Bool)
    }

    static func parse(_ markdown: String) -> [MarkdownBlock] {
        var blocks: [MarkdownBlock] = []
        var paragraph: [String] = []
        let lines = markdown.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var index = 0

        func flushParagraph() {
            if !paragraph.isEmpty {
                blocks.append(.paragraph(paragraph.joined(separator: "\n")))
                paragraph.removeAll()
            }
        }

        while index < lines.count {
            let line = lines[index]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                flushParagraph()
                index += 1
                continue
            }

            // Fenced code
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                flushParagraph()
                let fence = String(trimmed.prefix(3))
                var code: [String] = []
                index += 1
                while index < lines.count, !lines[index].trimmingCharacters(in: .whitespaces).hasPrefix(fence) {
                    code.append(lines[index])
                    index += 1
                }
                blocks.append(.code(code.joined(separator: "\n")))
                index += 1
                continue
            }

            // Heading
            if let match = trimmed.firstMatch(of: /^(#{1,6})\s+(.*?)\s*#*$/) {
                flushParagraph()
                blocks.append(.heading(level: match.1.count, text: String(match.2)))
                index += 1
                continue
            }

            // Horizontal rule
            if trimmed.wholeMatch(of: /([-*_])(\s*\1){2,}/) != nil {
                flushParagraph()
                blocks.append(.rule)
                index += 1
                continue
            }

            // Table: a header row followed by a |---| separator row
            if trimmed.hasPrefix("|"), index + 1 < lines.count,
               lines[index + 1].trimmingCharacters(in: .whitespaces).wholeMatch(of: /\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?/) != nil {
                flushParagraph()
                let header = tableCells(trimmed)
                var rows: [[String]] = []
                index += 2
                while index < lines.count {
                    let row = lines[index].trimmingCharacters(in: .whitespaces)
                    guard row.hasPrefix("|") else { break }
                    rows.append(tableCells(row))
                    index += 1
                }
                blocks.append(.table(header: header, rows: rows))
                continue
            }

            // Block quote (merge consecutive lines)
            if trimmed.hasPrefix(">") {
                flushParagraph()
                var quote: [String] = []
                while index < lines.count {
                    let q = lines[index].trimmingCharacters(in: .whitespaces)
                    guard q.hasPrefix(">") else { break }
                    quote.append(String(q.dropFirst()).trimmingCharacters(in: .whitespaces))
                    index += 1
                }
                blocks.append(.quote(quote.joined(separator: "\n")))
                continue
            }

            // List items
            let indent = line.prefix(while: { $0 == " " || $0 == "\t" })
                .reduce(0) { $0 + ($1 == "\t" ? 4 : 1) } / 2
            if let match = trimmed.firstMatch(of: /^[-*+]\s+\[([ xX])\]\s+(.*)$/) {
                flushParagraph()
                blocks.append(.listItem(marker: .task(done: match.1 != " "), indent: indent, text: String(match.2)))
                index += 1
                continue
            }
            if let match = trimmed.firstMatch(of: /^[-*+•]\s+(.*)$/) {
                flushParagraph()
                blocks.append(.listItem(marker: .bullet, indent: indent, text: String(match.1)))
                index += 1
                continue
            }
            if let match = trimmed.firstMatch(of: /^(\d{1,3})[.)]\s+(.*)$/) {
                flushParagraph()
                blocks.append(.listItem(marker: .number(String(match.1)), indent: indent, text: String(match.2)))
                index += 1
                continue
            }

            // Lazy continuation of a list item
            if paragraph.isEmpty, case .listItem(let marker, let level, let text)? = blocks.last, line.first == " " {
                blocks[blocks.count - 1] = .listItem(marker: marker, indent: level, text: text + "\n" + trimmed)
                index += 1
                continue
            }

            paragraph.append(trimmed)
            index += 1
        }
        flushParagraph()
        return blocks
    }

    private static func tableCells(_ row: String) -> [String] {
        var text = row
        if text.hasPrefix("|") { text.removeFirst() }
        if text.hasSuffix("|") { text.removeLast() }
        return text.split(separator: "|", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
    }

    /// Inline Markdown (bold, italic, code, links). Only http(s) and mailto links stay tappable.
    static func inline(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace,
            failurePolicy: .returnPartiallyParsedIfPossible
        )
        guard var attributed = try? AttributedString(markdown: text, options: options) else {
            return AttributedString(text)
        }
        for run in attributed.runs {
            if let url = run.link, !["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") {
                attributed[run.range].link = nil
            }
        }
        return attributed
    }
}

/// Pre-parsed block with inline `AttributedString`s ready to render.
private nonisolated enum RenderedMarkdownBlock: Sendable {
    case heading(level: Int, text: AttributedString)
    case paragraph(AttributedString)
    case listItem(marker: MarkdownBlock.ListMarker, indent: Int, text: AttributedString)
    case quote(AttributedString)
    case code(String)
    case table(header: [AttributedString], rows: [[AttributedString]])
    case rule

    init(_ block: MarkdownBlock) {
        switch block {
        case .heading(let level, let text): self = .heading(level: level, text: MarkdownBlock.inline(text))
        case .paragraph(let text): self = .paragraph(MarkdownBlock.inline(text))
        case .listItem(let marker, let indent, let text): self = .listItem(marker: marker, indent: indent, text: MarkdownBlock.inline(text))
        case .quote(let text): self = .quote(MarkdownBlock.inline(text))
        case .code(let code): self = .code(code)
        case .table(let header, let rows):
            self = .table(header: header.map(MarkdownBlock.inline), rows: rows.map { $0.map(MarkdownBlock.inline) })
        case .rule: self = .rule
        }
    }
}

private nonisolated final class RenderedMarkdownBox: NSObject {
    let blocks: [RenderedMarkdownBlock]
    init(_ blocks: [RenderedMarkdownBlock]) { self.blocks = blocks }
}

private nonisolated enum MarkdownRenderCache {
    nonisolated(unsafe) static let cache: NSCache<NSString, RenderedMarkdownBox> = {
        let c = NSCache<NSString, RenderedMarkdownBox>()
        c.countLimit = 128
        return c
    }()

    static func blocks(for markdown: String) -> [RenderedMarkdownBlock] {
        let key = markdown as NSString
        if let hit = cache.object(forKey: key) { return hit.blocks }
        let parsed = MarkdownBlock.parse(markdown).map(RenderedMarkdownBlock.init)
        cache.setObject(RenderedMarkdownBox(parsed), forKey: key)
        return parsed
    }
}

/// Renders coach Markdown as native SwiftUI text, styled like the web's `MarkdownContent`.
/// Body text inherits the caller's font and color.
struct MarkdownView: View, Equatable {
    let markdown: String
    @Environment(\.slop) private var theme

    init(_ markdown: String) {
        self.markdown = markdown
    }

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.markdown == rhs.markdown
    }

    var body: some View {
        let blocks = MarkdownRenderCache.blocks(for: markdown)
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                view(for: block)
            }
        }
        .lineSpacing(2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }

    @ViewBuilder
    private func view(for block: RenderedMarkdownBlock) -> some View {
        switch block {
        case .heading(let level, let text):
            Text(text)
                .displayFont(level <= 1 ? 20 : level == 2 ? 16 : 14)
                .foregroundStyle(SlopTheme.ink)
                .padding(.top, level <= 2 ? 6 : 2)
                .accessibilityAddTraits(.isHeader)
        case .paragraph(let text):
            Text(text)
        case .listItem(let marker, let indent, let text):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                switch marker {
                case .bullet:
                    Text(verbatim: "•").opacity(0.55)
                case .number(let n):
                    Text(verbatim: "\(n).").monospacedDigit().fontWeight(.semibold).opacity(0.6)
                case .task(let done):
                    Image(systemName: done ? "checkmark.square.fill" : "square")
                        .foregroundStyle(done ? theme.accent : SlopTheme.muted)
                }
                Text(text)
            }
            .padding(.leading, 4 + CGFloat(indent) * 16)
        case .quote(let text):
            Text(text)
                .italic()
                .foregroundStyle(SlopTheme.secondary)
                .padding(.leading, 14)
                .overlay(alignment: .leading) {
                    Rectangle().fill(theme.accent.opacity(0.6)).frame(width: 2)
                }
        case .code(let code):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(verbatim: code)
                    .monoFont(12, weight: .regular)
                    .padding(10)
            }
            .background(Color(light: 0x000000, dark: 0xFFFFFF, lightAlpha: 0.06, darkAlpha: 0.1), in: .rect(cornerRadius: 8))
        case .table(let header, let rows):
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                    GridRow {
                        ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                            Text(cell)
                                .bodyFont(12, weight: .bold)
                                .foregroundStyle(SlopTheme.ink)
                                .padding(.horizontal, 12).padding(.vertical, 8)
                        }
                    }
                    .background(theme.panel.opacity(0.6))
                    Hairline().gridCellUnsizedAxes(.horizontal)
                    ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                Text(cell)
                                    .bodyFont(12)
                                    .foregroundStyle(SlopTheme.body)
                                    .padding(.horizontal, 12).padding(.vertical, 8)
                            }
                        }
                        if index < rows.count - 1 {
                            Hairline().opacity(0.6).gridCellUnsizedAxes(.horizontal)
                        }
                    }
                }
            }
            .overlay(alignment: .top) { Hairline() }
            .overlay(alignment: .bottom) { Hairline() }
        case .rule:
            Hairline().padding(.vertical, 4)
        }
    }
}

#Preview {
    ScrollView {
        MarkdownView("""
        ## Week in review
        Solid **consistency** this week — 5 of 6 runs done.

        - Easy runs stayed in *Zone 2*
        - Long run: 12 mi @ 9:05/mi
          1. Negative split
        > Keep the easy days easy.

        | Day | Plan |
        |-----|------|
        | Tue | 6 × 800m |
        | Sat | 14 mi long |
        """)
        .padding()
    }
}

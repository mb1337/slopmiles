import SwiftUI

/// The web app's custom bottom-nav icons (src/components/NavIcons.tsx), drawn on a 24×24 grid.
struct NavIcon: View {
    enum Kind {
        case training, roadmap, chat, races, settings
    }

    let kind: Kind
    var active = false
    var size: CGFloat = 20

    @Environment(\.slop) private var theme

    var body: some View {
        let stroke = active ? theme.accent : SlopTheme.navStroke
        let fill = active ? theme.accentSoft : SlopTheme.navFill
        let dot = active ? theme.accent : SlopTheme.navDot
        let surface = theme.surface

        Canvas { context, canvasSize in
            let s = canvasSize.width / 24
            context.scaleBy(x: s, y: s)
            func strokeStyle(_ width: CGFloat, dash: [CGFloat] = []) -> StrokeStyle {
                StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round, dash: dash)
            }
            func circle(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat) -> Path {
                Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
            }

            switch kind {
            case .training:
                let outer = Path(roundedRect: CGRect(x: 2.5, y: 5.5, width: 19, height: 13), cornerRadius: 6.5)
                context.fill(outer, with: .color(fill))
                context.stroke(outer, with: .color(stroke), style: strokeStyle(1.9))
                let inner = Path(roundedRect: CGRect(x: 6, y: 9, width: 12, height: 6), cornerRadius: 3)
                context.stroke(inner, with: .color(stroke), style: StrokeStyle(lineWidth: 1.5, dash: [2.5, 2]))
                let badge = circle(17.5, 7.5, 2.2)
                context.fill(badge, with: .color(dot))
                context.stroke(badge, with: .color(surface), lineWidth: 1)

            case .roadmap:
                var route = Path()
                route.move(to: CGPoint(x: 5.5, y: 18.5))
                route.addCurve(to: CGPoint(x: 12, y: 12), control1: CGPoint(x: 5.5, y: 14.5), control2: CGPoint(x: 9, y: 14.5))
                route.addCurve(to: CGPoint(x: 18.5, y: 5.5), control1: CGPoint(x: 15, y: 9.5), control2: CGPoint(x: 18.5, y: 9.5))
                context.stroke(route, with: .color(stroke), style: strokeStyle(2, dash: [2.8, 2.4]))
                for (x, y, r, color, width) in [(5.5, 18.5, 2.6, fill, 1.9), (12, 12, 2.2, fill, 1.8), (18.5, 5.5, 2.8, dot, 1.8)] {
                    let c = circle(x, y, r)
                    context.fill(c, with: .color(color))
                    context.stroke(c, with: .color(stroke), lineWidth: width)
                }

            case .chat:
                var whistle = Path()
                whistle.move(to: CGPoint(x: 4.5, y: 13.5))
                whistle.addCurve(to: CGPoint(x: 10.6, y: 7.8), control1: CGPoint(x: 4.5, y: 10.2), control2: CGPoint(x: 7.2, y: 7.8))
                whistle.addLine(to: CGPoint(x: 19.5, y: 7.8))
                whistle.addLine(to: CGPoint(x: 19.5, y: 11.2))
                whistle.addLine(to: CGPoint(x: 15.4, y: 12.2))
                whistle.addCurve(to: CGPoint(x: 15.6, y: 13.5), control1: CGPoint(x: 15.5, y: 12.6), control2: CGPoint(x: 15.6, y: 13))
                whistle.addCurve(to: CGPoint(x: 10, y: 19), control1: CGPoint(x: 15.6, y: 16.6), control2: CGPoint(x: 13.1, y: 19))
                whistle.addCurve(to: CGPoint(x: 4.5, y: 13.5), control1: CGPoint(x: 6.9, y: 19), control2: CGPoint(x: 4.5, y: 16.6))
                whistle.closeSubpath()
                context.fill(whistle, with: .color(fill))
                context.stroke(whistle, with: .color(stroke), style: strokeStyle(1.9))
                context.fill(circle(10, 13.5, 1.8), with: .color(dot))
                var puffs = Path()
                puffs.move(to: CGPoint(x: 13, y: 4.2))
                puffs.addLine(to: CGPoint(x: 14, y: 5.8))
                puffs.move(to: CGPoint(x: 17.2, y: 3.8))
                puffs.addLine(to: CGPoint(x: 16.5, y: 5.6))
                context.stroke(puffs, with: .color(dot), style: strokeStyle(1.8))

            case .races:
                var pole = Path()
                pole.move(to: CGPoint(x: 6, y: 20))
                pole.addLine(to: CGPoint(x: 6, y: 4.5))
                context.stroke(pole, with: .color(stroke), style: strokeStyle(2))
                var flag = Path()
                flag.move(to: CGPoint(x: 6, y: 5.2))
                flag.addCurve(to: CGPoint(x: 16.2, y: 5.4), control1: CGPoint(x: 9.5, y: 3.8), control2: CGPoint(x: 12.5, y: 6.8))
                flag.addCurve(to: CGPoint(x: 19.5, y: 5.8), control1: CGPoint(x: 17.8, y: 4.8), control2: CGPoint(x: 19, y: 5.3))
                flag.addLine(to: CGPoint(x: 19.5, y: 13.2))
                flag.addCurve(to: CGPoint(x: 6, y: 13.4), control1: CGPoint(x: 16.2, y: 14.5), control2: CGPoint(x: 12.5, y: 11.7))
                flag.closeSubpath()
                context.fill(flag, with: .color(fill))
                context.stroke(flag, with: .color(stroke), style: strokeStyle(1.9))
                var star = Path()
                let points: [(CGFloat, CGFloat)] = [
                    (11, 7.6), (11.6, 9.1), (13.2, 9.2), (12, 10.2), (12.4, 11.7),
                    (11, 10.9), (9.6, 11.7), (10, 10.2), (8.8, 9.2), (10.4, 9.1),
                ]
                star.addLines(points.map { CGPoint(x: $0.0, y: $0.1) })
                star.closeSubpath()
                context.fill(star, with: .color(dot))

            case .settings:
                var rails = Path()
                for y in [7.0, 12.0, 17.0] {
                    rails.move(to: CGPoint(x: 4, y: y))
                    rails.addLine(to: CGPoint(x: 20, y: y))
                }
                context.stroke(rails, with: .color(stroke), style: strokeStyle(1.9))
                for (x, y, color) in [(9.0, 7.0, fill), (15.5, 12.0, dot), (10.5, 17.0, fill)] {
                    let knob = circle(x, y, 2.6)
                    context.fill(knob, with: .color(color))
                    context.stroke(knob, with: .color(stroke), lineWidth: 1.85)
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

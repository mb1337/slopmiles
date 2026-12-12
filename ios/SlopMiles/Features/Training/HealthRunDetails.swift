import SwiftUI

/// The extra Apple Health metrics under a logged run: time in heart-rate zones, running form,
/// effort, conditions, and the watch's laps or segments.
struct HealthRunDetails: View {
    let health: HealthRunSummary

    @Environment(\.units) private var units

    private static let zoneHues: [Hue] = [.sky, .emerald, .amber, .orange, .rose]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let zones = health.hrZoneSeconds, zones.count == 5, zones.reduce(0, +) > 0 {
                zoneBar(zones)
            }
            if !chips.isEmpty {
                FlowLayout(spacing: 14, lineSpacing: 4) {
                    ForEach(chips, id: \.self) { Text($0) }
                }
                .monoFont(11, weight: .semibold)
                .foregroundStyle(SlopTheme.muted)
            }
            if let laps = health.laps, laps.count > 1 {
                lapList(laps)
            }
        }
    }

    private var chips: [String] {
        var out: [String] = []
        if health.isIndoor == true { out.append(String(localized: "Indoor")) }
        if let effort = health.effortScore {
            out.append(String(localized: "Effort \(Int(effort.rounded()))/10"))
        } else if let estimated = health.estimatedEffortScore {
            out.append(String(localized: "Est. effort \(estimated.formatted(.number.precision(.fractionLength(1))))/10"))
        }
        if let power = health.averagePowerWatts { out.append("\(Int(power.rounded())) W") }
        if let stride = health.averageStrideLengthMeters {
            out.append(String(localized: "Stride \(stride.formatted(.number.precision(.fractionLength(2)))) m"))
        }
        if let gct = health.averageGroundContactTimeMs { out.append(String(localized: "GCT \(Int(gct.rounded())) ms")) }
        if let vo = health.averageVerticalOscillationCm {
            out.append(String(localized: "VO \(vo.formatted(.number.precision(.fractionLength(1)))) cm"))
        }
        if let decoupling = health.aerobicDecouplingPct {
            out.append(String(localized: "Decoupling \(decoupling.formatted(.number.precision(.fractionLength(1))))%"))
        }
        if let trimp = health.trimp, trimp > 0 { out.append(String(localized: "Load \(Int(trimp.rounded()))")) }
        if let recovery = health.heartRateRecoveryBpm {
            out.append(String(localized: "HR recovery −\(Int(recovery.rounded()))"))
        }
        if let temp = health.temperatureC {
            let value = units.units == .mi ? "\(Int((temp * 9 / 5 + 32).rounded()))°F" : "\(Int(temp.rounded()))°C"
            out.append(health.humidityPercent.map { "\(value) · \(Int($0.rounded()))%" } ?? value)
        }
        if let kcal = health.activeEnergyKcal { out.append("\(Int(kcal.rounded())) kcal") }
        return out
    }

    private func zoneBar(_ zones: [Double]) -> some View {
        let total = zones.reduce(0, +)
        return VStack(alignment: .leading, spacing: 6) {
            EyebrowText(String(localized: "Heart Rate Zones"))
            GeometryReader { proxy in
                HStack(spacing: 2) {
                    ForEach(0..<5, id: \.self) { index in
                        if zones[index] > 0 {
                            Self.zoneHues[index].solid
                                .frame(width: max(2, (proxy.size.width - 8) * zones[index] / total))
                        }
                    }
                }
            }
            .frame(height: 8)
            .clipShape(.rect(cornerRadius: 4))
            FlowLayout(spacing: 10, lineSpacing: 4) {
                ForEach(0..<5, id: \.self) { index in
                    if zones[index] >= 30 {
                        HStack(spacing: 4) {
                            Circle().fill(Self.zoneHues[index].solid).frame(width: 6, height: 6)
                            Text("Z\(index + 1) \(UnitFormatter.minutes(zones[index] / 60))")
                        }
                    }
                }
            }
            .monoFont(10, weight: .semibold)
            .foregroundStyle(SlopTheme.muted)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(
            (0..<5).filter { zones[$0] >= 30 }
                .map { String(localized: "Zone \($0 + 1): \(UnitFormatter.minutes(zones[$0] / 60))") }
                .joined(separator: ", ")
        )
    }

    private func lapList(_ laps: [HealthLap]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            EyebrowText(laps.first?.kind == "segment" ? String(localized: "Segments") : String(localized: "Laps"))
            Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 4) {
                ForEach(laps.prefix(30), id: \.index) { lap in
                    GridRow {
                        Text("\(lap.index)").foregroundStyle(SlopTheme.faint)
                        Text(UnitFormatter.duration(seconds: lap.durationSeconds))
                        Text(lap.distanceMeters.map { units.distance(meters: $0) } ?? "—")
                        Text(lap.averageSpeedMps.map { units.pace(speedMps: $0) } ?? "—")
                        Text(lap.averageHeartrate.map { "\(Int($0.rounded())) bpm" } ?? "—")
                    }
                }
            }
            .monoFont(11, weight: .medium)
            .foregroundStyle(SlopTheme.body)
        }
    }
}

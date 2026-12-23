"""Programmatic 2-page two-column Micro/Nano-Optics sample paper generator and human-grade translation map."""

from __future__ import annotations

import math
import re
from pathlib import Path

import pymupdf


SAMPLE_FILENAME = "sample_metalens_paper.pdf"
SAMPLE_TITLE = "Achromatic Dielectric Metalens for Broadband Near-Infrared Focusing"


# High-quality human-grade Chinese translations matched cleanly against every prose sentence in the sample PDF.
SAMPLE_TRANSLATIONS_BY_EN: dict[str, str] = {
    "PaperLens Research Group, Department of Micro/Nano-Optics and Electronic Information Engineering.": (
        "PaperLens 研究团队，微纳光学与电子信息工程系。"
    ),
    "Broadband achromatic focusing remains a fundamental challenge for planar metasurface optics due to strong intrinsic phase dispersion.": (
        "由于固有的强相位色散效应，宽带消色差聚焦仍然是平面超表面光学领域的一项核心挑战。"
    ),
    "Here, we design and numerically demonstrate a polarization-insensitive all-dielectric metalens composed of amorphous silicon nanopillars operating across the near-infrared spectrum from 1200 nm to 1600 nm.": (
        "本文设计并数值验证了一种由非晶硅纳米柱构成的偏振不敏感全电介质超透镜，可在 1200 nm 至 1600 nm 的近红外波段内稳定工作。"
    ),
    "By simultaneously engineering the reference phase shift and group delay of subwavelength waveguide modes, the metalens achieves diffraction-limited focusing with a numerical aperture of 0.45 and an average focusing efficiency of 74.2%.": (
        "通过协同调控亚波长波导模式的参考相位偏移与群延迟，该超透镜实现了衍射极限聚焦，数值孔径达到 0.45，平均聚焦效率高达 74.2%。"
    ),
    "Conventional refractive optical lenses rely on curved glass surfaces and propagation phase accumulation to shape an incident wavefront, making them bulky and difficult to integrate into compact nanophotonics platforms.": (
        "传统折射光学透镜依赖弯曲玻璃表面及传播相位累积来调控入射波前，导致其体积庞大，难以集成到紧凑型纳米光子学平台中。"
    ),
    "Over the past decade, optical metasurfaces have emerged as ultrathin metamaterial interfaces capable of abruptly tailoring amplitude, phase shift, and polarization at the subwavelength scale.": (
        "过去十年间，光学超表面作为超薄超构材料界面脱颖而出，能够在亚波长尺度上实现振幅、相位偏移与偏振态的突变调控。"
    ),
    "Early plasmonic metasurfaces suffered from severe ohmic absorption in metallic nanostructures, which severely limited their transmittance in the near-infrared band.": (
        "早期的等离激元超表面受限于金属纳米结构中严重的欧姆吸收损耗，在近红外波段的透射率受到极大制约。"
    ),
    "To overcome these losses, high-refractive-index dielectric resonators leveraging electric and magnetic Mie resonance have attracted intense interest for high-efficiency flat optics.": (
        "为克服上述损耗，基于电偶极与磁偶极米氏共振的高折射率电介质谐振腔在高效率平面光学领域引起了广泛关注。"
    ),
    "However, a standard metalens designed for a single wavelength exhibits severe chromatic aberration, because both the required hyperbolic phase profile and the nanopillar phase response vary rapidly with wavelength.": (
        "然而，针对单一波长设计的常规超透镜存在严重色差，因为所需的双曲相位分布以及纳米柱自身的相位响应都会随波长快速变化。"
    ),
    "Correcting this dispersion across a broad bandwidth without sacrificing focusing efficiency or numerical aperture is essential for practical infrared imaging and integrated waveguide coupling.": (
        "在不牺牲聚焦效率或数值孔径的前提下实现宽带色散补偿，对实用化红外成像与集成波导耦合至关重要。"
    ),
    "To focus normally incident plane waves from different wavelengths onto the same focal plane at distance f, the metalens must impart a spatially and spectrally varying phase profile.": (
        "为使不同波长的正入射平面波汇聚到距透镜为 f 的同一焦平面上，超透镜必须引入随空间位置和波长共同变化的相位分布。"
    ),
    "Here, r denotes the radial coordinate, f is the constant focal length, and C(λ) represents an additional frequency-dependent phase offset that relaxes the required group delay range.": (
        "式中，r 表示径向坐标，f 为恒定焦距，C(λ) 表示附加的频率相关相位偏置项，用于放宽所需的群延迟调控范围。"
    ),
    "Expanding the target phase around the center angular frequency reveals that each subwavelength unit cell must independently satisfy both the base phase shift and its linear frequency derivative, known as the group delay.": (
        "将目标相位在中心角频率附近展开可以发现，每个亚波长单元结构必须同时独立满足基准相位偏移及其关于频率的一阶导数（即群延迟）。"
    ),
    "We construct a library of symmetric amorphous silicon nanopillars with a height of 950 nm on a fused silica substrate, ensuring zero birefringence for circular or linear polarization.": (
        "我们在熔融石英衬底上构建了高度为 950 nm 的对称非晶硅纳米柱单元库，确保在圆偏振或线偏振入射下均无双折射效应。"
    ),
    "Full-wave three-dimensional FDTD simulations are carried out to map the complex transmittance, effective permittivity, and waveguide dispersion of every candidate geometry.": (
        "通过全波三维时域有限差分（FDTD）仿真，我们完整标定了每个候选几何结构的复透射率、等效介电常数与波导色散特性。"
    ),
    "Fig. 1. Simulated broadband performance of the dielectric metalens across 1200 to 1600 nm, showing near-constant focal length (top) and diffraction-limited focal spot profiles with high focusing efficiency (bottom).": (
        "图 1. 电介质超透镜在 1200 至 1600 nm 宽带范围内的仿真性能：上图显示焦距几乎保持恒定，下图展示了接近衍射极限的焦斑轮廓与高聚焦效率。"
    ),
    "As shown in Fig. 1, the simulated focal length stays tightly centered around 48.0 um with a relative focal shift below 1.8% across the entire 400 nm near-infrared bandwidth.": (
        "如图 1 所示，在整个 400 nm 近红外带宽内，仿真得到的焦距紧密稳定在 48.0 μm 附近，相对焦移低于 1.8%。"
    ),
    "By contrast, a conventional chromatic Fresnel metalens exhibits a focal shift exceeding 28% over the same spectral window.": (
        "相比之下，传统色散型菲涅尔超透镜在相同光谱窗口内的焦移超过 28%。"
    ),
    "The measured full width at half maximum of the focal spot closely matches the theoretical Airy diffraction limit at every sampled wavelength, confirming clean wavefront convergence without noticeable sidelobes.": (
        "在每一个采样波长处，焦斑的半高全宽均与理论艾里衍射极限高度吻合，证实了波前汇聚干净利落且无明显旁瓣。"
    ),
    "Furthermore, the high-index dielectric nanopillars suppress back-reflection and confine electromagnetic energy via coupled dipole and quadrupole modes rather than lossy surface plasmonic currents.": (
        "此外，高折射率电介质纳米柱通过耦合偶极子与四极子模式而非高损耗表面等离激元电流来局域电磁能量，从而有效抑制了背向反射。"
    ),
    "As a result, the average reflectance remains below 9% while the total transmittance exceeds 88% across the operating band.": (
        "因此，在工作波段内，器件的平均反射率保持在 9% 以下，总透射率超过 88%。"
    ),
    "Near-field inspections indicate that adjacent subwavelength elements exhibit negligible evanescent wave crosstalk because the lattice period is carefully tuned below the substrate diffraction threshold.": (
        "近场分布分析表明，由于晶格周期被精确控制在衬底衍射阈值以下，相邻亚波长单元之间的倏逝波串扰几乎可以忽略不计。"
    ),
    "In future work, integrating this achromatic architecture with high Q-factor photonic crystal cavities or bound state in the continuum resonators could enable active spectral filtering and tunable optical chirality.": (
        "在后续工作中，将该消色差架构与高品质因数光子晶体微腔或连续域束缚态谐振腔相集成，有望实现主动光谱滤波与可调谐光学手性。"
    ),
    "Monolithic stacking with planar Bragg grating reflectors and Fabry-Perot interferometers also provides a promising route toward compact hyperspectral micro-spectrometers.": (
        "将其与平面布拉格光栅反射镜及法布里-珀罗干涉仪进行单片堆叠，也为紧凑型高光谱微型光谱仪提供了一条极具前景的技术路线。"
    ),
    "In summary, we demonstrated a broadband achromatic dielectric metalens operating across 1200 to 1600 nm using dispersion-engineered silicon nanopillars.": (
        "综上所述，我们利用色散调控型硅纳米柱展示了一种工作于 1200 至 1600 nm 波段的宽带消色差电介质超透镜。"
    ),
    "The proposed design maintains polarization-insensitive, diffraction-limited focusing with high transmittance and minimal focal shift, paving the way for miniaturized near-infrared cameras and integrated nanophotonics sensors.": (
        "所提出的设计兼顾了偏振不敏感特性、衍射极限聚焦、高透射率与极小焦移，为微型化近红外成像相机及集成纳米光子学传感器奠定了基础。"
    ),
}


def _render_optical_chart_png(output_path: Path) -> Path:
    """Render a crisp publication-style synthetic Micro/Nano-Optics dual-panel figure PNG via PyMuPDF."""
    doc = pymupdf.open()
    try:
        page = doc.new_page(width=460, height=270)
        # Clean ivory-white figure canvas with subtle border
        page.draw_rect(
            pymupdf.Rect(0, 0, 460, 270),
            color=(0.82, 0.85, 0.88),
            fill=(0.992, 0.994, 0.996),
            width=1.0,
        )

        # Panel (a): Focal Length & Focusing Efficiency vs Wavelength
        p1 = pymupdf.Rect(46, 28, 434, 126)
        page.draw_rect(p1, color=(0.25, 0.30, 0.36), fill=(1, 1, 1), width=0.9)
        page.insert_text((52, 21), "(a) Broadband Achromatic Focal Stability & Efficiency", fontsize=9.2, fontname="hebo", color=(0.12, 0.16, 0.22))

        # Horizontal grid lines in Panel (a)
        for frac in (0.25, 0.5, 0.75):
            y = p1.y0 + frac * p1.height
            page.draw_line((p1.x0, y), (p1.x1, y), color=(0.90, 0.92, 0.94), width=0.5, dashes="[2 2] 0")

        # Vertical grid lines (1200, 1300, 1400, 1500, 1600 nm)
        wavelengths = [1200, 1300, 1400, 1500, 1600]
        for idx, wl in enumerate(wavelengths):
            x = p1.x0 + (idx / 4.0) * p1.width
            if 0 < idx < 4:
                page.draw_line((x, p1.y0), (x, p1.y1), color=(0.92, 0.94, 0.95), width=0.5, dashes="[2 2] 0")
            page.insert_text((x - 11, p1.y1 + 11), f"{wl}", fontsize=7.5, fontname="helv", color=(0.25, 0.30, 0.36))

        page.insert_text((p1.x0 + p1.width / 2 - 42, p1.y1 + 21), "Wavelength (nm)", fontsize=7.8, fontname="helv", color=(0.20, 0.25, 0.32))
        page.insert_text((8, 62), "f (um)", fontsize=7.5, fontname="helv", color=(0.06, 0.46, 0.43))
        page.insert_text((10, 74), "52", fontsize=7.0, fontname="helv", color=(0.35, 0.40, 0.45))
        page.insert_text((10, 96), "48", fontsize=7.0, fontname="helv", color=(0.35, 0.40, 0.45))
        page.insert_text((10, 118), "40", fontsize=7.0, fontname="helv", color=(0.35, 0.40, 0.45))

        # Curve 1: Achromatic metalens focal length (nearly flat at 48.0 um, teal)
        achro_pts: list[tuple[float, float]] = []
        chrom_pts: list[tuple[float, float]] = []
        eff_pts: list[tuple[float, float]] = []
        steps = 24
        for i in range(steps + 1):
            t = i / steps
            x = p1.x0 + t * p1.width
            # Focal length ~48.0 +/- 0.45 um mapped to y around 60% up
            f_achro = 48.0 + 0.45 * math.sin(2.0 * math.pi * t) - 0.15 * math.cos(3.0 * math.pi * t)
            y_achro = p1.y1 - ((f_achro - 36.0) / 22.0) * p1.height
            achro_pts.append((x, y_achro))

            # Chromatic reference drops strongly from 55 um -> 39 um (amber dashed)
            f_chrom = 55.5 - 16.0 * t
            y_chrom = p1.y1 - ((f_chrom - 36.0) / 22.0) * p1.height
            chrom_pts.append((x, y_chrom))

            # Focusing efficiency 71% -> 77% (indigo)
            eff = 73.5 + 3.5 * math.sin(math.pi * t) - 1.2 * (t - 0.5) ** 2
            y_eff = p1.y1 - ((eff - 55.0) / 35.0) * p1.height
            eff_pts.append((x, y_eff))

        for idx in range(len(achro_pts) - 1):
            page.draw_line(chrom_pts[idx], chrom_pts[idx + 1], color=(0.85, 0.47, 0.04), width=1.4, dashes="[3 2] 0")
            page.draw_line(eff_pts[idx], eff_pts[idx + 1], color=(0.24, 0.36, 0.68), width=1.3)
            page.draw_line(achro_pts[idx], achro_pts[idx + 1], color=(0.06, 0.46, 0.43), width=2.0)

        for idx in range(0, len(achro_pts), 4):
            page.draw_circle(achro_pts[idx], 2.4, color=(0.06, 0.46, 0.43), fill=(1, 1, 1), width=1.1)

        # Legend inside Panel (a)
        page.draw_line((265, 38), (282, 38), color=(0.06, 0.46, 0.43), width=2.0)
        page.insert_text((286, 40.5), "Achromatic f (48.0 um)", fontsize=7.0, fontname="helv", color=(0.12, 0.16, 0.22))
        page.draw_line((265, 49), (282, 49), color=(0.85, 0.47, 0.04), width=1.4, dashes="[3 2] 0")
        page.insert_text((286, 51.5), "Chromatic Fresnel Ref.", fontsize=7.0, fontname="helv", color=(0.12, 0.16, 0.22))
        page.draw_line((265, 60), (282, 60), color=(0.24, 0.36, 0.68), width=1.3)
        page.insert_text((286, 62.5), "Focusing Eff. (74.2%)", fontsize=7.0, fontname="helv", color=(0.12, 0.16, 0.22))

        # Panel (b): Normalized Focal Spot Intensity Profile (Airy Diffraction Limit)
        p2 = pymupdf.Rect(46, 162, 434, 246)
        page.draw_rect(p2, color=(0.25, 0.30, 0.36), fill=(1, 1, 1), width=0.9)
        page.insert_text((52, 155), "(b) Focal Plane Intensity Cut (1400 nm, NA = 0.45)", fontsize=9.2, fontname="hebo", color=(0.12, 0.16, 0.22))

        for frac in (0.25, 0.5, 0.75):
            y = p2.y0 + frac * p2.height
            page.draw_line((p2.x0, y), (p2.x1, y), color=(0.90, 0.92, 0.94), width=0.5, dashes="[2 2] 0")

        # Plot sinc^2 diffraction-limited profile & simulated metalens profile
        airy_pts: list[tuple[float, float]] = []
        sim_pts: list[tuple[float, float]] = []
        samples = 80
        for i in range(samples + 1):
            u = -4.0 + 8.0 * (i / samples)  # radial position in um
            x = p2.x0 + (i / samples) * p2.width
            arg = math.pi * u * 0.82
            airy = 1.0 if abs(arg) < 1e-6 else (math.sin(arg) / arg) ** 2
            sim = min(1.0, airy * 0.97 + 0.025 * math.exp(-((u / 2.2) ** 2)))
            airy_pts.append((x, p2.y1 - 4 - airy * (p2.height - 10)))
            sim_pts.append((x, p2.y1 - 4 - sim * (p2.height - 10)))

        # Shaded glow under simulated spot
        poly = [(p2.x0, p2.y1 - 2), *sim_pts, (p2.x1, p2.y1 - 2)]
        page.draw_polyline(poly, color=None, fill=(0.06, 0.46, 0.43), fill_opacity=0.14)

        for idx in range(len(sim_pts) - 1):
            page.draw_line(airy_pts[idx], airy_pts[idx + 1], color=(0.45, 0.50, 0.56), width=1.2, dashes="[2 2] 0")
            page.draw_line(sim_pts[idx], sim_pts[idx + 1], color=(0.06, 0.46, 0.43), width=1.8)

        # Axis labels for Panel (b)
        for idx, pos in enumerate([-4, -2, 0, 2, 4]):
            x = p2.x0 + (idx / 4.0) * p2.width
            page.insert_text((x - 5, p2.y1 + 10), f"{pos}", fontsize=7.5, fontname="helv", color=(0.25, 0.30, 0.36))
        page.insert_text((p2.x0 + p2.width / 2 - 44, p2.y1 + 20), "Radial Position x (um)", fontsize=7.8, fontname="helv", color=(0.20, 0.25, 0.32))
        page.insert_text((8, 180), "Norm.", fontsize=7.2, fontname="helv", color=(0.35, 0.40, 0.45))
        page.insert_text((10, 190), "I(x)", fontsize=7.2, fontname="helv", color=(0.35, 0.40, 0.45))

        page.draw_line((282, 174), (298, 174), color=(0.06, 0.46, 0.43), width=1.8)
        page.insert_text((302, 176.5), "FDTD Metalens Spot", fontsize=7.0, fontname="helv", color=(0.12, 0.16, 0.22))
        page.draw_line((282, 185), (298, 185), color=(0.45, 0.50, 0.56), width=1.2, dashes="[2 2] 0")
        page.insert_text((302, 187.5), "Airy Diffraction Limit", fontsize=7.0, fontname="helv", color=(0.12, 0.16, 0.22))

        pix = page.get_pixmap(dpi=180)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        pix.save(str(output_path))
    finally:
        doc.close()
    return output_path


def _register_unicode_fonts(page: pymupdf.Page) -> dict[str, str]:
    """Register Unicode-capable TrueType fonts on Windows if present, falling back to PDF base fonts."""
    fonts = {"serif": "tiro", "sans": "helv", "bold": "hebo"}
    candidates = [
        ("serif", "utf_serif", Path("C:/Windows/Fonts/times.ttf")),
        ("sans", "utf_sans", Path("C:/Windows/Fonts/arial.ttf")),
        ("bold", "utf_bold", Path("C:/Windows/Fonts/arialbd.ttf")),
    ]
    for key, alias, path in candidates:
        if path.exists():
            page.insert_font(fontname=alias, fontfile=str(path))
            fonts[key] = alias
    return fonts


def _insert_block(
    page: pymupdf.Page,
    x: float,
    y: float,
    width: float,
    text: str,
    *,
    fontsize: float = 9.5,
    fontname: str = "tiro",
    lineheight: float = 1.32,
    color: tuple[float, float, float] = (0.12, 0.15, 0.19),
    align: int = 0,
) -> float:
    """Insert wrapped text into a rect and return the bottom Y coordinate after the block."""
    max_height = 500.0
    rect = pymupdf.Rect(x, y, x + width, y + max_height)
    spare = page.insert_textbox(
        rect,
        text,
        fontsize=fontsize,
        fontname=fontname,
        lineheight=lineheight,
        color=color,
        align=align,
    )
    if spare < 0:
        raise RuntimeError(f"Sample PDF layout overflow for block: {text[:40]}")
    used_height = max_height - spare
    return y + used_height


def ensure_sample_pdf(samples_dir: Path, *, force_regenerate: bool = False) -> Path:
    """Create the 2-page two-column Micro/Nano-Optics sample PDF if not already generated."""
    samples_dir.mkdir(parents=True, exist_ok=True)
    pdf_path = samples_dir / SAMPLE_FILENAME
    chart_png = samples_dir / "_sample_fig1.png"

    if not force_regenerate and pdf_path.exists() and pdf_path.stat().st_size > 10_000:
        return pdf_path

    _render_optical_chart_png(chart_png)

    doc = pymupdf.open()
    try:
        doc.set_metadata(
            {
                "title": SAMPLE_TITLE,
                "author": "PaperLens Research Group",
                "subject": "Micro/Nano-Optics Achromatic Dielectric Metalens",
            }
        )

        # Standard US Letter: 612 x 792 pt
        page_w, page_h = 612.0, 792.0
        margin_x = 46.0
        gutter = 20.0
        col_w = (page_w - 2 * margin_x - gutter) / 2.0
        left_x = margin_x
        right_x = margin_x + col_w + gutter

        # ===================== PAGE 1 =====================
        p1 = doc.new_page(width=page_w, height=page_h)
        f1 = _register_unicode_fonts(p1)
        y = 42.0

        y = _insert_block(
            p1,
            margin_x,
            y,
            page_w - 2 * margin_x,
            SAMPLE_TITLE,
            fontsize=15.5,
            fontname=f1["bold"],
            lineheight=1.22,
            color=(0.08, 0.14, 0.22),
            align=1,
        )
        y += 6.0
        y = _insert_block(
            p1,
            margin_x,
            y,
            page_w - 2 * margin_x,
            "PaperLens Research Group, Department of Micro/Nano-Optics and Electronic Information Engineering.",
            fontsize=9.2,
            fontname=f1["sans"],
            lineheight=1.25,
            color=(0.32, 0.38, 0.45),
            align=1,
        )
        y += 8.0
        p1.draw_line((margin_x, y), (page_w - margin_x, y), color=(0.06, 0.46, 0.43), width=1.0)
        y += 12.0

        # Full-width Abstract
        y = _insert_block(
            p1,
            margin_x,
            y,
            page_w - 2 * margin_x,
            "Abstract",
            fontsize=11.0,
            fontname=f1["bold"],
            color=(0.06, 0.46, 0.43),
        )
        y += 3.0
        abstract_text = (
            "Broadband achromatic focusing remains a fundamental challenge for planar metasurface "
            "optics due to strong intrinsic phase dispersion. Here, we design and numerically "
            "demonstrate a polarization-insensitive all-dielectric metalens composed of amorphous "
            "silicon nanopillars operating across the near-infrared spectrum from 1200 nm to 1600 nm. "
            "By simultaneously engineering the reference phase shift and group delay of subwavelength "
            "waveguide modes, the metalens achieves diffraction-limited focusing with a numerical "
            "aperture of 0.45 and an average focusing efficiency of 74.2%."
        )
        y = _insert_block(
            p1,
            margin_x,
            y,
            page_w - 2 * margin_x,
            abstract_text,
            fontsize=9.5,
            fontname=f1["serif"],
            lineheight=1.34,
        )
        y += 14.0
        p1.draw_line((margin_x, y), (page_w - margin_x, y), color=(0.84, 0.87, 0.90), width=0.7)
        y += 14.0

        # Two-column section on Page 1
        y_left = y
        y_right = y

        # Left Column: 1. Introduction
        y_left = _insert_block(
            p1,
            left_x,
            y_left,
            col_w,
            "1. Introduction",
            fontsize=11.5,
            fontname=f1["bold"],
            color=(0.08, 0.14, 0.22),
        )
        y_left += 5.0
        intro_p1 = (
            "Conventional refractive optical lenses rely on curved glass surfaces and propagation "
            "phase accumulation to shape an incident wavefront, making them bulky and difficult to "
            "integrate into compact nanophotonics platforms. Over the past decade, optical "
            "metasurfaces have emerged as ultrathin metamaterial interfaces capable of abruptly "
            "tailoring amplitude, phase shift, and polarization at the subwavelength scale. Early "
            "plasmonic metasurfaces suffered from severe ohmic absorption in metallic nanostructures, "
            "which severely limited their transmittance in the near-infrared band."
        )
        y_left = _insert_block(p1, left_x, y_left, col_w, intro_p1, fontsize=9.5, fontname=f1["serif"], lineheight=1.36)
        y_left += 10.0

        intro_p2 = (
            "To overcome these losses, high-refractive-index dielectric resonators leveraging electric "
            "and magnetic Mie resonance have attracted intense interest for high-efficiency flat "
            "optics. However, a standard metalens designed for a single wavelength exhibits severe "
            "chromatic aberration, because both the required hyperbolic phase profile and the "
            "nanopillar phase response vary rapidly with wavelength. Correcting this dispersion across "
            "a broad bandwidth without sacrificing focusing efficiency or numerical aperture is "
            "essential for practical infrared imaging and integrated waveguide coupling."
        )
        y_left = _insert_block(p1, left_x, y_left, col_w, intro_p2, fontsize=9.5, fontname=f1["serif"], lineheight=1.36)

        # Right Column: 2. Design Principle
        y_right = _insert_block(
            p1,
            right_x,
            y_right,
            col_w,
            "2. Design Principle",
            fontsize=11.5,
            fontname=f1["bold"],
            color=(0.08, 0.14, 0.22),
        )
        y_right += 5.0
        design_p1 = (
            "To focus normally incident plane waves from different wavelengths onto the same focal "
            "plane at distance f, the metalens must impart a spatially and spectrally varying phase "
            "profile."
        )
        y_right = _insert_block(p1, right_x, y_right, col_w, design_p1, fontsize=9.5, fontname=f1["serif"], lineheight=1.36)
        y_right += 8.0

        eq_text = "φ(r, λ) = -(2π / λ) · (√(r² + f²) - f) + C(λ)   (1)"
        y_right = _insert_block(
            p1,
            right_x,
            y_right,
            col_w,
            eq_text,
            fontsize=9.4,
            fontname=f1["sans"],
            color=(0.06, 0.30, 0.38),
            align=1,
        )
        y_right += 8.0

        design_p2 = (
            "Here, r denotes the radial coordinate, f is the constant focal length, and C(λ) "
            "represents an additional frequency-dependent phase offset that relaxes the required "
            "group delay range. Expanding the target phase around the center angular frequency "
            "reveals that each subwavelength unit cell must independently satisfy both the base "
            "phase shift and its linear frequency derivative, known as the group delay."
        )
        y_right = _insert_block(p1, right_x, y_right, col_w, design_p2, fontsize=9.5, fontname=f1["serif"], lineheight=1.36)
        y_right += 10.0

        design_p3 = (
            "We construct a library of symmetric amorphous silicon nanopillars with a height of "
            "950 nm on a fused silica substrate, ensuring zero birefringence for circular or linear "
            "polarization. Full-wave three-dimensional FDTD simulations are carried out to map the "
            "complex transmittance, effective permittivity, and waveguide dispersion of every "
            "candidate geometry."
        )
        y_right = _insert_block(p1, right_x, y_right, col_w, design_p3, fontsize=9.5, fontname=f1["serif"], lineheight=1.36)

        # Page number footer
        p1.insert_text((page_w / 2 - 4, page_h - 24), "1", fontsize=8.5, fontname=f1["sans"], color=(0.45, 0.48, 0.52))

        # ===================== PAGE 2 =====================
        p2 = doc.new_page(width=page_w, height=page_h)
        f2 = _register_unicode_fonts(p2)
        y2_left = 48.0
        y2_right = 48.0

        # Embedded Figure 1 in Left Column
        fig_height = col_w * (270.0 / 460.0)
        fig_rect = pymupdf.Rect(left_x, y2_left, left_x + col_w, y2_left + fig_height)
        p2.insert_image(fig_rect, filename=str(chart_png))
        y2_left += fig_height + 6.0

        caption_text = (
            "Fig. 1. Simulated broadband performance of the dielectric metalens across 1200 to "
            "1600 nm, showing near-constant focal length (top) and diffraction-limited focal spot "
            "profiles with high focusing efficiency (bottom)."
        )
        y2_left = _insert_block(
            p2,
            left_x,
            y2_left,
            col_w,
            caption_text,
            fontsize=8.6,
            fontname=f2["sans"],
            lineheight=1.30,
            color=(0.24, 0.29, 0.36),
        )
        y2_left += 14.0

        # 3. Results and Discussion (Left Column)
        y2_left = _insert_block(
            p2,
            left_x,
            y2_left,
            col_w,
            "3. Results and Discussion",
            fontsize=11.5,
            fontname=f2["bold"],
            color=(0.08, 0.14, 0.22),
        )
        y2_left += 5.0
        results_p1 = (
            "As shown in Fig. 1, the simulated focal length stays tightly centered around 48.0 um "
            "with a relative focal shift below 1.8% across the entire 400 nm near-infrared "
            "bandwidth. By contrast, a conventional chromatic Fresnel metalens exhibits a focal "
            "shift exceeding 28% over the same spectral window. The measured full width at half "
            "maximum of the focal spot closely matches the theoretical Airy diffraction limit at "
            "every sampled wavelength, confirming clean wavefront convergence without noticeable "
            "sidelobes."
        )
        y2_left = _insert_block(p2, left_x, y2_left, col_w, results_p1, fontsize=9.5, fontname=f2["serif"], lineheight=1.36)
        y2_left += 10.0

        results_p2 = (
            "Furthermore, the high-index dielectric nanopillars suppress back-reflection and confine "
            "electromagnetic energy via coupled dipole and quadrupole modes rather than lossy "
            "surface plasmonic currents. As a result, the average reflectance remains below 9% while "
            "the total transmittance exceeds 88% across the operating band."
        )
        y2_left = _insert_block(p2, left_x, y2_left, col_w, results_p2, fontsize=9.5, fontname=f2["serif"], lineheight=1.36)

        # Right Column on Page 2
        results_p3 = (
            "Near-field inspections indicate that adjacent subwavelength elements exhibit negligible "
            "evanescent wave crosstalk because the lattice period is carefully tuned below the "
            "substrate diffraction threshold. In future work, integrating this achromatic "
            "architecture with high Q-factor photonic crystal cavities or bound state in the "
            "continuum resonators could enable active spectral filtering and tunable optical "
            "chirality. Monolithic stacking with planar Bragg grating reflectors and Fabry-Perot "
            "interferometers also provides a promising route toward compact hyperspectral "
            "micro-spectrometers."
        )
        y2_right = _insert_block(p2, right_x, y2_right, col_w, results_p3, fontsize=9.5, fontname=f2["serif"], lineheight=1.36)
        y2_right += 14.0

        # 4. Conclusion
        y2_right = _insert_block(
            p2,
            right_x,
            y2_right,
            col_w,
            "4. Conclusion",
            fontsize=11.5,
            fontname=f2["bold"],
            color=(0.08, 0.14, 0.22),
        )
        y2_right += 5.0
        conclusion_p1 = (
            "In summary, we demonstrated a broadband achromatic dielectric metalens operating across "
            "1200 to 1600 nm using dispersion-engineered silicon nanopillars. The proposed design "
            "maintains polarization-insensitive, diffraction-limited focusing with high transmittance "
            "and minimal focal shift, paving the way for miniaturized near-infrared cameras and "
            "integrated nanophotonics sensors."
        )
        y2_right = _insert_block(p2, right_x, y2_right, col_w, conclusion_p1, fontsize=9.5, fontname=f2["serif"], lineheight=1.36)

        p2.insert_text((page_w / 2 - 4, page_h - 24), "2", fontsize=8.5, fontname=f2["sans"], color=(0.45, 0.48, 0.52))

        doc.save(str(pdf_path))
    finally:
        doc.close()

    if chart_png.exists():
        chart_png.unlink()

    return pdf_path


def _norm_key(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip().lower()


def build_sample_translations_for_sentences(
    sentences: list[tuple[str, str]],
) -> dict[str, str]:
    """Map (seq_id, source_text) pairs to their human-grade Chinese translations."""
    normalized_lookup = {_norm_key(en): zh for en, zh in SAMPLE_TRANSLATIONS_BY_EN.items()}
    ordered_values = list(SAMPLE_TRANSLATIONS_BY_EN.values())

    mapped: dict[str, str] = {}
    for idx, (seq_id, source_text) in enumerate(sentences):
        key = _norm_key(source_text)
        if key in normalized_lookup:
            mapped[seq_id] = normalized_lookup[key]
        elif idx < len(ordered_values):
            mapped[seq_id] = ordered_values[idx]
    return mapped

import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

// The app's colors and its pixel font, shared by the planner screen and the assignments screen.

const Color cPaper       = Color(0xFFFFF8EE);
const Color cPaperShadow = Color(0xFFEDE0CC);
const Color cInk         = Color(0xFF2D1B00);
const Color cInkLight    = Color(0xFF5C3D1E);
const Color cRose        = Color(0xFFE8A0A0);
const Color cSage        = Color(0xFF8BAF7C);
const Color cAmber       = Color(0xFFD4A843);
const Color cTeal        = Color(0xFF6C8EBF);
const Color cLavender    = Color(0xFF9C7BBC );
const Color cPlum       = Color(0xFFB5838D);
const Color cStone      = Color(0xFFA39A8B);
const Color cFlag        = Color(0xFFF2C94C);
const Color cBg          = Color(0xFFC8B89A);
const Color cBgDark      = Color(0xFFA8966E);

/// Press Start 2P text in [color].
TextStyle px(double size, Color color,
        {double height = 1.8, double? letterSpacing, TextDecoration? decoration, FontWeight? weight}) =>
    GoogleFonts.pressStart2p(
        fontSize: size,
        color: color,
        height: height,
        letterSpacing: letterSpacing,
        decoration: decoration,
        decorationColor: color,
        fontWeight: weight);

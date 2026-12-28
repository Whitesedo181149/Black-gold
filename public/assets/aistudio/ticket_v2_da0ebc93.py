from PIL import Image, ImageDraw, ImageFont

F = "/usr/share/fonts/truetype/dejavu/"  # server par apna font folder do
GOLD, PALE, WHITE, DARK = (212,175,55), (250,226,140), (255,255,255), (14,12,10)
W, H = 1400, 620

def font(size, bold=True):
    return ImageFont.truetype(F + ("DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"), size)

def make_ticket(ticket_no, draw_name, user_name, price, start_date, closing_date, out):
    # golden glow wala dark background
    glow = Image.radial_gradient("L").resize((W * 2, H * 3)).crop((W//2, H//2, W//2 + W, H//2 + H))
    img = Image.composite(Image.new("RGB", (W, H), DARK), Image.new("RGB", (W, H), (70,52,14)), glow)
    d = ImageDraw.Draw(img)

    def text(x, y, value, size, color=WHITE, width=420, bold=True, anchor="la"):
        value = str(value)
        while size > 14 and d.textlength(value, font=font(size, bold)) > width:
            size -= 2
        d.text((x, y), value, font=font(size, bold), fill=color, anchor=anchor)

    d.rounded_rectangle((18, 18, W-18, H-18), 34, outline=GOLD, width=5)
    d.rounded_rectangle((32, 32, W-32, H-32), 24, outline=(120,96,30), width=2)

    text(70, 60, "★ BLACK GOLD ★", 62, PALE, 900)
    text(72, 145, draw_name, 36, WHITE, 900, False)

    for i, (label, value) in enumerate([("NAME", user_name), ("PRICE", f"₹{price}"),
                                        ("START DATE", start_date), ("CLOSING DATE", closing_date)]):
        x, y = 70 + (i % 2) * 470, 225 + (i // 2) * 150
        d.rounded_rectangle((x, y, x+440, y+125), 18, fill=(24,21,16), outline=(120,96,30), width=2)
        text(x+24, y+18, label, 22, GOLD)
        text(x+24, y+58, value, 40, WHITE, 395)

    # tear line aur side notches
    for y in range(50, H-50, 26):
        d.line((1030, y, 1030, y+13), fill=GOLD, width=3)
    for y in (18, H-18):
        d.ellipse((1002, y-28, 1058, y+28), fill=DARK, outline=GOLD, width=4)

    d.rounded_rectangle((1065, 170, 1345, 450), 22, fill=GOLD)
    text(1205, 215, "TICKET NUMBER", 24, DARK, 250, anchor="mm")
    text(1205, 310, ticket_no, 42, DARK, 250, anchor="mm")
    text(1205, 400, "ADMIT ONE ENTRY", 20, DARK, 250, anchor="mm")
    img.save(out)

make_ticket("BG-00000001", "Demo Draw", "Test User", 1, "27 Dec 2026", "05 Jan 2027", "ticket-v2.png")

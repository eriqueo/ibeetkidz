"""Build the enamel controls in the original Tiled registration boxes."""
from PIL import Image, ImageDraw


# Optical bounds for the older plaques. Rich cards carry exact alpha bounds.
PLAQUES = {
    "btn-nav-workshop": (.044, .254, .965, .703),
    "btn-nav-track": (.067, .255, .948, .734),
    "btn-nav-yard": (.049, .225, .951, .733),
    "btn-send-to-yard": (.099, .179, .901, .811),
    "btn-newcar": (.098, .179, .901, .81),
    "btn-transport-play": (.18, .155, .841, .833),
}
WORDS = {
    "btn-nav-workshop": "WORKSHOP", "btn-nav-track": "TRACK", "btn-nav-yard": "YARD",
    "btn-send-to-yard": "TO YARD", "btn-newcar": "NEW CAR", "btn-nav-map": "MAP",
    "btn-track-ride": "RIDE", "btn-transport-play": "PLAY", "btn-transport-stop": "STOP",
    "btn-transport-slow": "SLOWER", "btn-transport-fast": "FASTER", "btn-transport-loop": "LOOP",
}
INK, GOLD, CREAM = "#332939", "#d99c55", "#fff1c5"

# Five-column station lettering. One source pixel is a full stroke, so a
# caption survives the nearest-neighbour scale used by the game canvas.
STATION_TYPE = {
    "A":"0e11111f111111", "C":"0f10101010100f", "D":"1e11111111111e",
    "E":"1f10101e10101f", "F":"1f10101e101010", "H":"1111111f111111",
    "I":"0e04040404040e", "K":"11121418141211", "L":"1010101010101f",
    "M":"111b1515111111", "N":"11191915131311", "O":"0e11111111110e",
    "P":"1e11111e101010", "R":"1e11111e141211", "S":"0f10100e01011e",
    "T":"1f040404040404", "W":"1111111515150a", "Y":"11110a04040404",
    " ":"00000000000000",
}


def lettering(word):
    image = Image.new("RGBA",(6*len(word)-1,7))
    for i,char in enumerate(word):
        for y,row in enumerate(bytes.fromhex(STATION_TYPE[char])):
            for x in range(5):
                if row & (16 >> x):
                    image.putpixel((6*i+x,y),(255,241,197,255))
    return image


def symbol(word):
    tile = Image.new("RGBA", (28, 20))
    d = ImageDraw.Draw(tile)
    if word == "MAP":
        for x, a, b, color in [(2, 5, 2, CREAM), (10, 2, 5, GOLD), (18, 5, 2, CREAM)]:
            d.polygon([(x,a),(x+8,b),(x+8,b+12),(x,a+12)], fill=color)
    elif word in ("RIDE", "NEW CAR"):
        d.rectangle((2,3,11,5), fill=GOLD)
        d.rectangle((3,5,10,14), fill=CREAM)
        d.rectangle((5,6,8,9), fill=INK)
        d.rectangle((11,8,22,14), fill=GOLD)
        d.rectangle((18,4,21,8), fill=GOLD)
        for x in (4,16):
            d.ellipse((x,13,x+5,18), fill=CREAM)
            d.point((x+2,15),fill=INK)
    elif word in ("TRACK", "TO YARD", "YARD"):
        for y in (5,10,15): d.line((4,y,24,y), fill=GOLD,width=2)
        for x in (7,21): d.line((x,2,x,18), fill=CREAM,width=3)
    elif word == "WORKSHOP":
        d.polygon([(1,9),(14,1),(27,9)],fill=GOLD)
        d.rectangle((5,9,23,17),fill=CREAM)
        d.rectangle((11,11,17,17),fill=INK)
    elif word == "PLAY": d.polygon([(7,1),(24,10),(7,19)], fill=CREAM)
    elif word == "STOP": d.rounded_rectangle((6,2,22,18),radius=2,fill=CREAM)
    elif word == "LOOP":
        d.arc((4,3,24,17),25,330,fill=CREAM,width=3)
        d.polygon([(18,8),(25,10),(25,3)],fill=CREAM)
    else:
        d.rectangle((4,9,24,12), fill=CREAM)
        if word == "FASTER": d.rectangle((12,2,16,18),fill=CREAM)
    return tile


def control_face(name, source):
    key, _, state = name.rpartition("-")
    word = WORDS.get(key)
    if not word:
        return source
    if key in PLAQUES:
        bounds = tuple(round(v*s) for v,s in zip(PLAQUES[key], source.size*2))
    else:
        bounds = source.getchannel("A").getbbox()
    # These faces are drawn on a 60-pixel grid. Half-size source canvases still
    # exceed their rendered size and preserve the normalized Tiled placements.
    x, y, right, bottom = (round(edge / 2) for edge in bounds)
    w, h = right-x, bottom-y
    wide = w > 1.55*h
    # Draw in a compact pixel grid. The shadow contracts under the key on press.
    height = 60
    width = round(height*w/h)
    face = Image.new("RGBA",(width,height))
    d = ImageDraw.Draw(face)
    top = 4 if state == "pressed" else 0
    d.rounded_rectangle((0,0,width-1,59),radius=8,fill=INK)
    d.rounded_rectangle((2,top+1,width-3,54+top),radius=6,fill=GOLD)
    d.rounded_rectangle((4,top+3,width-5,51+top),radius=5,fill="#4b3440")
    enamel = "#844351" if word=="STOP" else "#315f68" if key.startswith("btn-nav") or wide else "#39634e"
    d.rounded_rectangle((6,top+5,width-7,49+top),radius=4,fill=enamel)
    for px in (6,width-9): d.rectangle((px,top+6,px+2,top+8),fill=CREAM)
    icon = symbol(word)
    size = (39,28) if wide else (35,25)
    face.alpha_composite(icon.resize(size,Image.Resampling.NEAREST),(9 if wide else (width-size[0])//2,top+(13 if wide else 6)))
    label = lettering(word)
    room = width-(55 if wide else 10)
    scale = min(room/label.width,(17 if wide else 12)/label.height)
    label = label.resize((round(label.width*scale),round(label.height*scale)),Image.Resampling.NEAREST)
    face.alpha_composite(label,((width-label.width+ (42 if wide else 0))//2,top+(28-label.height//2 if wide else 35)))
    out = Image.new("RGBA",(round(source.width/2),round(source.height/2)))
    out.paste(face.resize((w,h),Image.Resampling.NEAREST),(x,y))
    return out

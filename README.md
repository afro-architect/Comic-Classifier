# Comic Classifier

**Teach a machine, see a comic.**

Train an image classifier in your browser from webcam frames or dropped images — then, instead of confidence bars, an "artist agent" draws every prediction as a pen-and-ink comic panel, live. A session becomes a little black-and-white story of what the camera saw, which you can export as a stitched PNG or a multi-page comic book PDF.

Built as a STEAM / AI-literacy teaching tool: the machine learning is real and inspectable, but the visible output is a drawing, not a number.

Your camera pictures stay in your browser: the classifier and the drawing both run on your own device, and no picture is uploaded. The first time you open the app it downloads a few model files (the AI cutout and the AI depth guess). After that they are saved by your browser. The optional caption feature, if you turn it on, sends text only, never a picture.

---

## Work in progress: read this first

This tool is not finished. The goal is simple: when the camera sees something, the pen-and-ink artist should draw what is really there, with the right outline, the right fingers and handles, and the right amount of detail. Right now it gets this right some of the time and misses at other times. We are testing, finding what goes wrong, and fixing it one piece at a time.

### Who this is for

This tool is meant for students of color, and for Black and brown students in particular, in schools where most students are not the people that AI tools are usually built and tested on. If it works well only on light skin, it has failed at its main job, and we will say so plainly. Students will also use it in rooms they cannot control: bright, dim, cluttered, shared. So the rule for this project is that dark skin, mixed lighting and busy rooms are the main test, not extra tests added at the end.

### What we are trying to get right

- **Accurate drawings from the camera.** Outlines that follow the real edge of the object. Fingers, thumbs, and handles that show up. Holes (like the inside of a mug handle) that stay open.
- **Many skin tones.** The drawing step must work for light and dark skin, in bright and dim rooms, and on light and dark backgrounds. Some of our early versions did not. One of them treated skin on a light wall as a shadow and erased part of a hand. We fixed that, and we keep testing.
- **Many bodies and many tools.** People hold things differently. Some use assistive tools, such as a prosthetic hand, a hearing aid, a cane, a switch, or a communication device. We have not tested these yet. They are part of the goal, not something we can promise today.
- **Less work for the person using it.** A plain wall helps, but nobody should have to rearrange their room for the tool to work. When the tool struggles, the tool should adapt first.

### What does not work well yet

- Busy backgrounds and several objects in one picture can still confuse it.
- Hard shadows can look like part of the object.
- Pale objects on pale backgrounds (a white mug on a white wall) are hard to find.
- Thin parts like fingers are the least reliable. Thumbs are often missed. Curled fingers in a fist draw as faint knuckle lines, not as separate fingers.
- A hand held very close, filling the whole frame, is not found by the hand finder, so it falls back to the older, weaker method.
- The classifier learns only from the pictures you record. If your samples show only one kind of face, hand, or skin tone, it will do worse on others. Record a mix of people and lighting.
- We have tested with small sets of stock photos on a computer and with Monica's own photos and GIFs, but not yet with a measured range of dark skin tones, or with students. Until we do, treat every result as unproven for any one person. Please report what you see.

### The words you will see, in plain language

- **Classifier:** the part that learns from your example pictures and guesses what it is looking at now. It runs on MobileNet, a small AI model that turns a picture into a list of numbers.
- **Artist:** the part that draws the panel. It does not decide what the object is. It draws the shape the camera sees.
- **Mask:** a black and white picture where white means "this is the object". Everything in the drawing starts from the mask.
- **Cutout (AI cutout):** a second, smarter way to make the mask. An AI model picks the object out of the frame, starting from a point in the middle. It helps most on busy backgrounds.
- **Hand finder:** an AI model that looks for hands anywhere in the picture and marks 21 joints on each one (fingertips, knuckles, wrist). When it finds a hand, the cutout starts from those joints instead of the middle of the frame, which helps with hands held off to the side or beside a shirt or sweater. It also uses a small face finder, only to keep faces and hair out of a hand's cutout. These models are trained on photos, so they may be less reliable for some skin tones and some hands, and for hands that look different from the ones it learned from. We are measuring this and will publish what we find.
- **Depth (AI depth):** a guess, from one flat picture, of which parts are near and which are far. We use it for shading and for drawing the background in layers.
- **Pixel:** one tiny square of a picture. The camera analysis works on a small grid of pixels.
- **Voxel:** a pixel in 3D, a small cube. Voxel art is built from cubes. This project borrows the idea: the artist builds the object from simple solid shapes and then draws them. It does not scan a real 3D model, so its depth is mostly an educated guess.
- **Primitive:** one of those simple solid shapes: a box, a sphere, a cylinder, a cone, a capsule, a torus (a donut). The artist fits one or more to the object. Fingers are often fitted as capsules.
- **Add and subtract:** the same idea as "union" and "difference" in 3D modelling programs. Add puts a shape in. Subtract cuts a shape out, like the hole of a mug handle.
- **Outline:** the heavy line around the shape. When the object runs off the edge of the frame (an arm, for example), the line now stops at the edge instead of closing around it.
- **Shading and hatching:** the pen lines that show light and dark. Dark parts get more lines.
- **Unsure panel:** a panel the artist draws with a question mark when the picture does not look like anything it was taught, or the scene is empty or too busy.
- **Grep:** a text search tool programmers use to find a word across many files. We use it to find where something happens in the code. It is not part of the app.

### Test log

We keep a plain record of what we tried and what happened, including failures. These are stock photos picked by eye, not a measured range of skin tones, and not students. Treat the numbers as a starting point.

**Round 1 (hand finder, 27 photos of brown and dark brown hands in varied light and rooms):** a hand was found in 22 of 27. When found, the cutout followed the hand cleanly, including a palm held off to one side against a sweater and a palm beside a white shirt. Before the hand finder, the same photos often drew the sweater or the shirt instead of the hand.

**Hands the finder missed in round 1:** a hand gripping a cane in warm low light, a phone held to the ear, an extreme close-up of fingers filling the frame, and fingertips gripping the top of a sheet of paper.

![Round 1: hand-guided cutouts on 15 darker-skin test photos](docs/testing/hl_seg.jpg)

Round 1 cutouts: the hand finder guides where the cutout goes.

![Round 1: drawings made from those cutouts](docs/testing/n2.jpg)

Round 1 drawings from the same photos.

**Round 2 (changes):** a blurred hand close to the camera is now picked over a small hand behind it, two hands are followed instead of one, and a face finder keeps cheeks and hair out of a hand's cutout. Checked on six photos that were weak before. A boy with hands at his head now draws hands, not his face.

![Round 2: blurred palm, two hands, hand at face, mug, phone, tiny hand](docs/testing/f1.jpg)

Round 2: fixes and remaining failures side by side.

**Round 3 (curled fingers, mug and phone, small hands):** each finger gets a faint bone line and short crease marks at the knuckles. A finger whose tip has folded back toward the wrist is treated as curled (a geometry rule, so it does not depend on skin colour) and drawn as a rounded loop, like a short cylinder bent at its joints. A line between two neighbouring curled fingers is nudged onto a real shadow when there is a dip in brightness measured against that hand's own light and dark range; if there is no clear dip, the line is drawn lighter to show it is a guess. On the two thumbs-up photos the fist now shows stacked finger shapes. Open palms, and the dark hands in warm low light, were rechecked and did not pick up stray loops. Across 25 darker-skin photos, the full set is below. For a hand holding a mug or phone, one fix (pushing the cutout away from the forearm) made the mug photo worse, so we removed it; the hand still merges with the arm or shirt. For small hands, we tried re-running the cutout on a close crop around the hand, but in the test photos the hand finder never found the small hand in the full frame, so the crop never started. A raised fist in a full-body photo still draws most of the man. The next idea is to search the photo in tiles so small hands get found.

![Round 3: all 25 darker-skin test photos, photo then drawing](docs/testing/round3_all.jpg)

Round 3 on all 25 photos. Weak: the full-body raised fist draws the whole man, the phone-to-ear photos draw a blob, and small hands in group or full-person photos are not found.

![Round 3: mug, phone and small hands](docs/testing/g1.jpg)

![Round 3: more mug, phone and small-hand tests](docs/testing/g2.jpg)

Photos are free-to-use stock images from Pexels.

**Round 4 (held objects: mug and phone at the ear), tried and not shipped:** we tried to read a held object from the shape of the hand, the same way the curled fingers work. For a mug, the idea was a short cylinder inside the curl of the fingers. For a phone at the ear, the idea was a thin flat box along the hand, placed beside a detected face. Both ran on the test photos and neither made it in:

- A mug grip and a thumbs-up have almost the same hand measurements. Four fingers curled, thumb out, and a similar gap between thumb and fingertips. In our photos the mug grip measured 1.47 palm lengths of thumb-to-fingertip gap, and the two thumbs-up photos measured 1.15 and 1.48. The rule would have drawn a mug on a thumbs-up. Hand joints alone cannot tell them apart.
- For the phone at the ear, the face finder did not find the face in one of two ear photos (the hand covers the ear and cheek). We tried lowering the face finder's threshold. That found five faces in a photo with none, which would have cut false faces out of real hands, so we put it back. The second ear photo turned out to be a man holding a camera, not a phone, and the rule correctly stayed off.
- What it would take: finding the mug or phone itself with an object finder, then using the hand to place it. That also needs many more photos of mugs and phones in dark and light hands, in more light conditions.

**Round 5 (asking the cutout tool what is inside the curl), tried and not shipped:** the next idea was to probe the photo at a point inside the curl of the fingers and keep the result only if it was a compact, separate shape that touches the fingertips and does not run into the wrist. On the two thumbs-up photos and a second fist photo, the probe correctly found no object, so it did not draw a mug on a thumbs-up. On the one mug photo it also found no mug: the probes landed on the hand, the shirt, or a large blob the size of the man's chest, and the checks rejected all of them. The mug hangs below the hand by its handle, farther than the probe points reached. Widening the search risks accepting shirts and sleeves as mugs, and each probe adds processing time on every fist. We did not ship it.

Nothing from rounds 4 or 5 is in the app. The mug and phone photos still draw as a hand merged with the arm or shirt.

**Still weak:** a small hand in a full-person photo (set aside for now), a hand holding a mug or phone (the hand merges with the arm or shirt, and the handle opening does not show), and curled fingers (faint lines inside the fist, not separate fingers).

**Round 6 (an object finder, stage 1), in progress:** we added a small object-detection model (MediaPipe EfficientDet-Lite0, about 14 MB, 80 everyday categories including cup, cell phone, bottle and book). If an object it finds sits against the fingertips and palm, the tool adds it to the cutout and draws a cylinder (cups, bottles) or a box (phones, books). Results on our dark-skin photos: it found the mug (cup, 0.77) and the phone held in two hands (cell phone, 0.70). The phone now draws as a clear box around the hands. The mug is still drawn as a hand-and-arm blob with only a faint cylinder, so the mug case is not fixed. It found no object on the thumbs-up photos, so no false mugs. A man holding a camera to his face was briefly labelled "sports ball" at 0.27, so we require 0.35 or higher. A phone held at the ear was not found, because the hand hides it. Images: `docs/testing/round6_held.png`.

**Round 6 wide test (25 darker-skin stock photos, object finder on):** the finder named a cup (0.77) on the mug photo, a cell phone (0.70) on the phone-in-hands photo, two cell phones (0.62, 0.48) on a woman holding a phone and a folder, and a low-score "sports ball" (0.27) and "handbag" (0.22) on the man with a camera. Only the first two sat against a hand, and nothing was drawn as a held object on any of the other 23 photos, so there were no false mugs on thumbs-ups, open palms or pointing hands. Photos with no object found: all the thumbs-up, open palm, pointing, and fist photos. Where it still fails: the mug is drawn as a hand-and-arm blob; the woman with the phone and folder is a blob, not a phone; the camera and phone-at-ear cases are not held objects in the drawing; five photos had no hand found at all (they include a full-body shot and an extreme close-up of fingers), so the finder never ran on them; the man with the phone at his ear got no object because the hand hides the phone. Busy and low-contrast scenes were only partly covered (the crowd and the outdoor field photo); dark objects on dark skin and low-light photos still need more photos. Images: `docs/testing/round6_all.jpg`.

**Round 7 (18 more photos: low light, busy rooms, dark objects, assistive items, plus an on/off setting):** the object finder is now a setting, "Find cups, phones and books in a hand", on by default. It downloads its 14 MB model only when it is on, and switching it off was tested to return no objects. Photos of darker skin used: a phone in a dark room, a phone lit by its own screen, a phone at night on a street, a phone by a window, mugs and cups, books, a water bottle, a library, a busy kitchen, a man with a cane, and a woman with a man behind her wheelchair. Findings, failures included:
- Found and named: cell phone at 0.76 on the screen-lit photo and on a woman by a window, 0.62 on a close-up of a hand holding a mug (mislabelled as a phone), cup at 0.50 on a woman with a white mug. A phone in a hand at night was found at 0.49.
- Missed or wrong: a water bottle in a dark-hoodie man was labelled "cup" at 0.27 and was not used. A man drinking from a bottle scored bottle 0.33 and phone 0.38, both low. Books held in a hand scored 0.21 to 0.24, too low to use. A cane was called "umbrella" 0.43 and "remote" 0.37, and wheelchairs were not named at all: this model has no cane or wheelchair class, which is the reason for the planned opt-in "look for anything" mode.
- No hand found, so nothing ran: a phone in a very dark room, a woman sitting on a bed, a man reading in a library, a woman in a kitchen, and the wheelchair photo.
- Drawings: even where an object was found the drawings are often rough. Wide photos where the person fills the frame come out as one blob, because the tool was built for one object near the middle of the frame. We did not tune for these.
- Not tested on a measured skin-tone scale: these are stock photos judged by eye.
Images: `docs/testing/round7_all.jpg`.

**Round 8 ("look for anything" mode, OWL-ViT):** added as a setting that is off by default, because it downloads about 155 MB (model: Xenova/owlvit-base-patch32, Apache-2.0, run in the browser with Transformers.js). It adds about 4 seconds per panel on a test computer with no graphics card. We ask it for named things: white cane, walking stick, crutch, wheelchair, coffee mug, smartphone, water bottle, book, headphones. Results on darker-skin photos, failures included:
- Better than the small finder on the cases it missed: the water bottle that the small finder called a weak "cup" scored bottle 0.44, a book held in a library scored 0.41, a mug scored 0.58, and a phone scored 0.57 to 0.66.
- Wheelchair: found at 0.42 on one photo, but it is too large to count as held, so it is named and not drawn.
- Cane: weak. Real canes scored only 0.08 to 0.12, and thin things (arms, edges) scored 0.06 to 0.10 on mug, book and bottle photos, so score alone cannot tell them apart. We keep only long, narrow boxes at 0.06 or higher. No cane was drawn on any test photo, so the cane is not fixed. A white cane held by a hand was not found on two of three photos.
- Headphones were sometimes reported on photos with phones (0.27 to 0.31): a false label.
- Drawings: a held book now draws as a box. A mug and a bottle are still drawn as hand blobs.
- Not tested: real classroom use, other assistive items such as hearing aids (it scored too low to trust, so we removed it from the list), and a measured range of skin tones.
Images: `docs/testing/round8_owl.jpg`.

**Lag warnings:** the strip above each panel now says "Checking what your hand is holding" during the object step, and warns when Look for anything is downloading or on, because it makes each panel a few seconds slower. The setting hints say the same.

**Round 9 (bug fix, cylinder drawing, stricter object picking):** 
- Bug found and fixed: the finger lines, knuckle line, curl loops and held-object shapes were being worked out but never drawn, because they were stored in a different point format than the drawing step reads. Since the fix, every hand shows its finger bones and knuckle line, and a held object is drawn as a bold cylinder (cups, bottles) or box (phones, books) on top of the hatching.
- The object picker is stricter: a held thing must be no more than about four palms across, and a cane must be gripped by the whole hand. This removed a false cane that appeared above a raised hand in a classroom photo. We also removed the "headphones" query, which mislabelled a camera and phones.
- Retest on all 25 darker-skin photos with the default settings: no object was drawn on any thumbs-up, open palm or pointing hand.
- Still weak: the cylinder for a mug is placed from a detector box, so it is often too big or off-centre (the first mug photo and the white mug photo are the clearest examples), and it sits on top of the hand blob instead of reshaping the whole drawing. The mug is not fixed. A phone and a book read as boxes more clearly.
- The detector can pick the wrong "cup": on the white mug photo, the highest-scoring cup box (0.50) was not the mug, while the real mug scored 0.30 and was skipped. We allow a lower score (0.25) only when four or more hand points touch the object.
Images: `docs/testing/round9_all.jpg` (all 25) and `docs/testing/round9_held.jpg` (mugs, phone and book).

**Round 10 (mug in a hand, naming):** Comparing yesterday's comic book (22 of 24 panels checked: 13 named mug or thumbs up at 100%, 6 unsure, 3 crowded) with today's (10 of 10 unsure) showed the naming had stopped working. In a small test (4 photos per class, stock photos, not a real camera) the three-neighbour vote split 2 to 1 and scored 0.67, just under the 0.7 threshold, so frames were drawn as unsure; a green mug in a hand was even named thumbs up because the hand dominates the match. Attempt: a similarity-weighted vote over the five closest samples. Result: mug alone 0.85, white mug in a hand 0.87, both named mug; green mug in a hand 0.57, now leaning the right way but still unsure. Regression check after the change (same small test): two thumbs-up photos named thumbs up at 0.97 and 1.00, an open-hand photo at 0.83, and one darker-skin photo I had filed as thumbs up was named mug at 0.57 (wrong, and still under the 0.7 threshold so it would draw unsure). Added nine more photos with darker skin (same small test, 4 training photos per class): five of five mugs named mug (0.61 to 0.92; the 0.61 one would still draw unsure), but thumbs up fared badly: a dark-skinned pair of thumbs up named thumbs up at 0.79 (correct), a mixed group of hands at mug 0.51, a small distant hand at mug 0.92, and a 3D dark-skinned illustration at mug 0.81. Likely causes: only a few thumbs-up training photos, a tiny hand in frame, and the mug class holding a dark-skinned example while the thumbs class holds few. Next: train on more darker-skin thumbs up photos and re-test. Follow-up: training on 14 photos (8 thumbs up with five darker-skin examples, 6 mugs with two darker-skin hands) and testing on 11 unseen photos named thumbs up correctly on 5 of 6 (0.74 to 1.00; the distant man went from mug 0.92 to thumbs up 0.74; the 3D illustration still reads mug 0.81) and mug on 3 of 5 (0.80, 0.84, 0.59 named mug; a woman drinking from a mug was a 0.50 tie; the white mug in a hand flipped to thumbs up 0.70, so adding thumbs samples cost us a mug). A hand-size gate (refusing when the silhouette covers under 2 percent of the frame) was tried and removed: the distant hand covered 11 percent because the silhouette includes the person, so it never fired. Lesson: the vote is balanced by sample counts, so mugs in hands need as many varied, darker-skin samples as thumbs up. Not yet checked: real cameras, your own samples. Also tried: cutting the held mug out and fitting shapes to it before drawing the hand (see docs/testing/round10_mug_only.png): the grey mug now gets its own cylinder but it sits off to the side; the green and white mugs still draw as a fist or a block.

**Where we left off (December 21, 2026):**
- Live on the site (pushed): the object finder, the opt-in look-for-anything mode, lag warnings, bold cylinder drawing, and the similarity-weighted vote for naming (commit d1c32e1).
- Local only, not pushed: README notes for the darker-skin retrain tests.
- Open problems, in order: (1) mugs held in a hand still draw as a fist or block and are easily named thumbs up, because the hand dominates the match; (2) the vote follows sample counts, so the mug and thumbs-up classes need equal, varied, darker-skin samples; (3) a mug alone, off-centre, has always drawn as a rounded block, not a regression; (4) a tiny or distant hand is not refused, it is just guessed.
- Uncombined test (same small model, 14 training photos, stock photos): thumbs up alone 4 of 4 named thumbs up (0.91 to 1.00); mug alone 6 of 7 named mug (0.81 to 1.00, four at 1.00). The miss was a black cup on a dark table, low contrast and small in a wide frame, named thumbs up at 0.62 (mug 0.38). So the weak spots are a mug held in a hand and dark objects on dark surfaces.
- To do on your side: clear saved samples on the live site and recapture 8 to 10 per class, mugs held and alone, then tell us what the comic book shows.
- Not yet tested: real phones and laptops, your students, assistive tech on real users, a labelled skin-tone range. Everything above is stock photos checked by eye.

**Next (planned, not done):** more photos of dark objects against dark skin and clothing, low light and busy rooms; a better way to find canes; drawing mugs and bottles as correctly sized cylinders; and measuring results by labelled skin tone. We chose not to use YOLO-World because its detector licence is AGPL-3.0. These models are trained on general photo collections, and nobody has published how they perform across skin tones for hands holding objects, so we have to measure it ourselves.

**Not done yet:** results grouped by labelled skin tone, tests in real classrooms, and tests with students and assistive tools.

### How we are improving it

1. Someone tries the tool and describes what looks wrong.
2. We find the step that caused it (the mask, the cutout, the shapes, the shading, or the outline).
3. We change that one step, and test it on real photos in a browser before we publish.
4. We write down what is still wrong.

### Our testing plan

Before we call any step "working", we test it on a set of photos that covers a range of dark skin tones, indoor and outdoor light, dim rooms, light behind the hand, white and pale walls, busy rooms, and hands holding objects. We will keep the results in the open, including where it fails, and we will fix failures before adding new features. Testing with students, with their permission and their families' permission, is the next step after the photo set.

If you try it, please tell us three things: what you pointed the camera at, what the drawing looked like, and what lighting and background you used. We read every report.

## Quick start

Requires **Node 18+** (developed on Node 20).

```bash
git clone <your-repo-url>
cd comic-classifier
npm install
npm run dev
```

Vite prints a local URL (usually `http://localhost:5173`). Open it in Chrome or Edge.

First load downloads MobileNet weights (~2 MB) from the TensorFlow.js CDN, so the very first run needs a network connection. Everything after that is local.

### Build

```bash
npm run build     # outputs static files to dist/
npm run preview   # serve the production build locally
```

`dist/` is a fully static bundle — drop it on GitHub Pages, Netlify, S3, or any static host. `vite.config.js` sets `base: './'` so it works from a subdirectory without changes.

### Camera notes

`getUserMedia` requires a secure context. `localhost` counts as secure, so `npm run dev` works, but a deployed copy must be served over **HTTPS**. If the camera is blocked or unavailable, the app stays fully usable — you can train *and* predict from uploaded images instead.

---

## How to use it

1. **Name your classes.** Two to six of them, on the "character sheets" panel. Anything the camera can see: `mug` and `hand`, `cat` and `lamp`, `me` and `empty desk`.
2. **Collect samples.** Hold *Hold to record* to grab webcam frames at roughly 8/sec, tap *Snap 1* for a single frame, or drop image files onto the card. Five samples per class is the minimum; twenty or so is much better. Move around a little while recording.
3. **Train.** Instant in the default k-NN mode. Advanced mode fits a small dense head and plots loss/accuracy per epoch.
4. **Watch it draw.** Point the camera. Every confident prediction that holds steady becomes an inked panel with a caption.
5. **Export.** *Export PNG* stitches the strip into one page; *Export comic book (PDF)* makes a multi-page book with a cast-of-characters cover.

The **artist's notebook** strip is a collapsible debug view (collapsed by default) showing the raw label, per-class confidences, and inference FPS — useful when you want students to see the numbers behind the drawing.

---

## How it works

### The machine learning — `src/ml/engine.js`

MobileNet v2 (`alpha=0.5`) is used purely as a **frozen feature extractor**. Every captured frame is drawn to a hidden 224×224 canvas and pushed through the network to produce a 1280-dimensional embedding.

Two heads sit on top of those embeddings:

- **k-NN (default).** `@tensorflow-models/knn-classifier`, The live result is a similarity-weighted vote of the five closest samples. "Training" is just storing embeddings, so it is instant and needs no GPU — which is the right feel for a classroom demo where you retrain constantly.
- **Dense head (advanced mode).** A `tf.sequential` model — dense 100 ReLU → dense `numClasses` softmax — fitted with adjustable epochs, batch size, and learning rate, reporting real per-epoch loss and accuracy.

Embeddings live in plain `Float32Array`s in React state; tensors exist only for the duration of an inference call, which keeps TF.js memory flat across a long session. Deleting a sample rebuilds the k-NN dataset from the surviving embeddings.

The live loop runs on `requestAnimationFrame` throttled to about 5 predictions/sec.

### The artist agent — `src/artist/`

This is the distinctive half of the project. It now draws from the camera picture (cutout, shapes, relief and hatching); the hand-authored motifs described in the table below came from the first version. It is fully procedural: **no image-generation API is involved in the default path.** Panels are composed and drawn from scratch every time.

| File | Role |
| --- | --- |
| `prng.js` | `mulberry32` seeded PRNG plus 1-D value noise for pen tremor. Seeds derive from class name + panel index, so a panel is reproducible. |
| `ink.js` | The nib engine. Every mark is a **filled** path, not a constant-width stroke — a spine is jittered, resampled, and offset along its normals by a pressure profile, which is what stops it looking like clipart. Also provides cross-hatch region fills at multiple angles and stipple/halftone scatter. |
| `motifs.js` | Fifteen hand-authored subject generators (cat, dog, face, hand, desk, mug, book, phone, plant, food, box, lamp, car, bottle, mystery), written in unit space and parameterised by the rng. Class names are fuzzy-matched to a motif via keyword lists plus edit distance, with a question-marked `mystery` fallback. |
| `narrator.js` | The recurring character — a noodle-limbed ink person in a beret holding a dip pen. Seven poses (pointing, shrugging, startled, delighted, scratching, asleep, saluting), chosen from confidence and whether the class just changed. Drawn with the same nib helpers so he never looks pasted in. |
| `captions.js` | The built-in wit. Caption pools keyed by motif category, confidence band, and narrative context — first sighting, returning class ("You again."), rapid flapping ("Slow down.") — with a seeded picker that avoids repeating a line back to back. 150+ lines total, no API key ever required. |
| `panel.js` | Composition. `buildPanel({ label, confidence, allScores, panelIndex, history, threshold })` returns `{ w, h, rotation, prims, texts, meta }` — background wash and hatching, subject, narrator, hand-drawn irregular border, caption box and speech bubble. Also builds the two idle panels (narrator asleep; blank page with an arrow). |

Panels are described as pure path data plus text runs, so the *same* description feeds the live SVG view in the DOM, the filmstrip thumbnails, and the PNG/PDF rasteriser (`src/lib/raster.js`). Text is drawn with `fillText` rather than embedded in SVG so the hand-lettered fonts survive rasterisation.

**The confused panel.** When the top two confidences are within 0.15, or the top confidence falls below the threshold, the artist renders the narrator scratching his head over two faint overlapping ghost sketches of the candidate motifs, captioned `???`. Low confidence produces a *drawing* about uncertainty rather than a small number.

### Panel gating

A new panel is appended only when all three conditions hold: the top prediction **changed**, its confidence clears the **threshold** (default 0.7, adjustable), and the new class stays on top through a **debounce window** (default 800 ms, adjustable). Without this the strip flickers uselessly.

### Optional AI mode — `src/lib/llm.js`

The settings drawer accepts an OpenAI-compatible API key, kept **in memory for the session only** and used for exactly two things:

- **Wittier captions** — an LLM writes a sub-12-word caption with the panel history as context for continuity.
- **High-fidelity re-ink** — image generation against a locked style prompt (`pen and ink comic panel, black and white, cross-hatching, hand-drawn border, single panel, subject: {label}, caption: '{caption}', no color, no photorealism`), applied to the **exported** strip rather than the live loop, because of latency and cost.

If no key is supplied, nothing degrades. The built-in caption engine and procedural renderer are the intended default experience, not a fallback.

---

## Project layout

```
src/
  App.jsx              app state, capture + prediction loops, panel gating
  main.jsx             entry point
  index.css            paper texture, ink tokens, Tailwind layers
  ml/engine.js         MobileNet backbone, k-NN head, dense head
  artist/
    prng.js            seeded rng + value noise
    ink.js             nib strokes, cross-hatching, stipple
    motifs.js          15 subject generators + fuzzy label matching
    narrator.js        the recurring character, 7 poses
    captions.js        150+ built-in caption lines
    panel.js           panel composition
  components/
    hand.jsx           hand-drawn UI primitives (buttons, inputs, frames, sliders)
    ClassCard.jsx      a "character sheet"
    CameraStage.jsx    webcam / still-image source + permission handling
    PanelStage.jsx     the large live panel
    Filmstrip.jsx      the running comic strip
    DebugStrip.jsx     collapsible raw-numbers view
    TrainChart.jsx     loss/accuracy plot for advanced mode
    SettingsDrawer.jsx thresholds, debounce, advanced mode, optional API key
    HintRibbon.jsx     dismissible 3-step onboarding
    Logo.jsx           inline SVG mark
  lib/
    raster.js          paint a panel model onto a 2-D canvas
    exporters.js       stitched PNG page + multi-page comic-book PDF
    llm.js             optional LLM caption + image-gen calls
    storage.js         in-memory session store
  shims/               no-op stubs for TF.js browser-storage model IO
public/fonts/          self-hosted Caveat, Patrick Hand, Rock Salt, Archivo
scripts/
  fetch-fonts.mjs      re-download and self-host the Google Fonts subsets
  render-preview.mjs   render sample panels headlessly for QA
```

### The `shims/` folder

`vite.config.js` installs a small plugin that redirects `@tensorflow/tfjs-core`'s `indexed_db` and `local_storage` model-IO handlers to no-op stubs. TF.js imports them unconditionally to register its save/load routers, but this app never saves models to browser storage — and some sandboxed embedding contexts forbid those APIs outright. Removing them also trims the bundle. If you want TF.js model persistence, delete the plugin and the shims.

### Session state

Classes, samples and the comic strip are saved on the device with IndexedDB, and small settings with localStorage, so a reload keeps them (`src/lib/storage.js`). If the browser blocks storage (some private windows), the app keeps them in memory until the tab closes.

---

## Fonts

Caveat, Patrick Hand, Rock Salt, and Archivo are self-hosted in `public/fonts/` rather than loaded from Google's CDN, so the app works offline and has no third-party font requests. Regenerate them with:

```bash
node scripts/fetch-fonts.mjs
```

---

## Accessibility and browser support

Keyboard operable throughout, with focus rings drawn as hand-sketched highlights, ARIA labels on the drawn controls, and `prefers-reduced-motion` respected for the panel draw-on animation.

Chromium-based browsers are best supported. Safari works but webcam capture is more restrictive. Requires WebGL for the TF.js backend.

---

## Ideas for extending it

- Export/import a trained class set as JSON so a teacher can hand students a pre-trained model.
- More motifs — each is a self-contained function in `motifs.js` drawn in unit space, so adding one is roughly 30 lines plus a keyword entry.
- A shared mode where two people train against the same feed and their strips diverge.

---

## Use of AI assistance

This project was made by Monica Leslie with an AI agent, Perplexity Computer. The table uses the [CRediT contributor roles](https://credit.niso.org/) to say who did what. AI tools cannot be authors or take responsibility for work, so Monica Leslie is the person accountable for this project, and Perplexity is listed as an AI tool, not as an author. This is a draft for Monica to correct and confirm.

| Role | Monica Leslie | Perplexity Computer (AI) |
| --- | --- | --- |
| Conceptualization | The idea and first written brief; that the artist draws what the camera sees, not the class name; the equity purpose (a tool students of color can use) and who it is for | Suggested options when asked |
| Methodology | A shape-building middle step (voxel-style primitives, adding and cutting away); curled fingers as cylinders with shadow lines; finding held mugs and phones; testing across darker skin tones and busy conditions; the rule that the app, not the user, handles busy backgrounds; comparing each panel with its camera picture; using the Lookbook mannequin's skin tones and undertones as a reference, and looking for photos that cover them; the hypothesis that too little darker-skin training data may explain some failures (not yet confirmed) | Turned these into working rules; recommended the models; changed the order for curled fingers to hand structure first, shadows second |
| Software | Directed what to build | Wrote and changed the code |
| Investigation | Tested on her own phone, spotted failures (including blobby drawings, missed fingers, lost drawings and lost finger cylinders) and set priorities | Ran the offline tests and diagnosed causes |
| Resources and data curation | Her own photos, GIFs and exported comic books as test material; what the test pictures should include | Gathered stock photos and public dataset samples |
| Formal analysis | | Counted and compared test results |
| Validation | Decides what counts as fixed, against her experience teaching in urban Title I schools | Ran repeat tests |
| Visualization | Set the drawing style, informed by her architecture training | Wrote the drawing code and test montages |
| Writing, original draft | Set the plain-language aim and tone | Drafted this README |
| Writing, review and editing | Reviews and corrects | Revises on request |
| Project administration and supervision | Sets priorities and approves every change before it goes live | |
| Funding acquisition | Not applicable | Not applicable |

The work has been tested by Monica on her own phone and in offline test browsers, not yet with students. All code changes went live only after Monica approved them.

---

## Credits and licence

Built with [React](https://react.dev), [Vite](https://vite.dev), [TensorFlow.js](https://www.tensorflow.org/js), [`@tensorflow-models/mobilenet`](https://github.com/tensorflow/tfjs-models/tree/master/mobilenet), [`@tensorflow-models/knn-classifier`](https://github.com/tensorflow/tfjs-models/tree/master/knn-classifier), [jsPDF](https://github.com/parallax/jsPDF), and [Tailwind CSS](https://tailwindcss.com).

Conceptually indebted to [Teachable Machine](https://teachablemachine.withgoogle.com/) and [Machine Learning for Kids](https://machinelearningforkids.co.uk/) — both excellent at making classifiers tangible. This project's wager is that replacing the confidence bar with a drawing makes the model's uncertainty *legible* to a wider audience.

MIT licensed.

## Round 11: busy rooms (22 December 2026)

**What failed.** In a test with four thumbs-up photos, the comic book's 21 panels came out as "unnamed · 97%" (panels 1 to 5) or "unsure" (6 to 21). None was named. The app compared the whole camera square, so the room counted as much as the hand. Separately, an unsure result was labelled "unnamed" once its mark was lost.

**Decision.** People should not have to tidy their background. The app does that work.

**Fix.** A hand finder and an object finder locate what is being shown, and the app crops to it (plus anything the hand is holding) before reading it and before drawing it. A much bigger, central object wins over a small hand off to the side. If nothing is found, it looks again at the middle of the frame, then reads the whole frame. Samples recorded before this change are set aside and need recording again.

**Test images.** Training: 16 thumbs-up photos from HaGRID (`ntsrigaud/hagrid-subset`, `train/like`) and 20 cups from Caltech-101. Testing: 18 other HaGRID thumbs-up photos, 37 other cups, the four photos above, and 37 made-up busy scenes (a cup photo pasted into a HaGRID room that also has a person giving a thumbs-up).

| Named correctly | Whole frame | Cropped |
| --- | --- | --- |
| Four darker-skin thumbs-up photos | 0 of 4 | 4 of 4 |
| Cup in a busy scene (made up) | 0 of 37 (30 named wrong) | 27 of 37 (3 named wrong) |
| Thumbs-up in real rooms | 18 of 18 | 17 of 18 |
| Cup photographed alone | 35 of 37 | 32 of 37 (2 named wrong) |

**Still weak.** Plain cup photos got slightly worse. The priority between a hand and an object was chosen after seeing the busy-scene results, so expect real life to score lower. Not yet tested: a real mug held in a real hand, a range of darker skin tones beyond one person, and speed on a phone.

**Test log.** Settings now has an opt-in log that saves the camera picture, the crop, the scores and the panel for each result and miss, on the device, and exports them as one web page.


### Round 11, second pass: a real mug in a real hand

**Test images.** 27 frames from a phone GIF (not stored in this repository): a black mug held in a darker-skin hand (11) and thumbs-up (16), in a kitchen, by a picture wall and over a dark table.

**What failed first.** A hand close to the camera was missed, and the app cropped to a glass dish, an arm, a calendar or a fingertip. **Fix.** Look again with the frame shrunk, then enlarged; ignore weak object guesses when there is no hand; keep a large held mug inside the crop.

| Named correctly, of 27 | Whole frame | Cropped |
| --- | --- | --- |
| Samples are other people's photos | 14 | 23 |
| Samples are every other frame | 27 | 26 |
| Samples of each gesture or mug come from other places | 24 | 24 |

Nothing was named wrong in either method. With other people's samples, the held mug did worse after cropping (7 of 11, was 9). These rules were tuned on these frames, so they are not a fair test of new ones.

Updated results for the first pass's images: four photos 4 of 4; busy scenes (made up) 26 of 37 named, 2 wrong; thumbs-up in rooms 18 of 18; cups alone 36 of 37. These replace the "Cropped" column above.

### Round 12: busy evening GIF, and panels that lost their drawings

**Test images.** A 9-frame phone GIF not used to tune anything: a darker-skin hand giving thumbs-up (4) and holding a black mug (5), over a laptop, DJ controller, lamp and coffee table. Also a 33-panel comic book exported from the phone.

| Named correctly, of 9 | Whole frame | Cropped |
| --- | --- | --- |
| Samples are other people's photos | 2 | 8 |
| Samples are the earlier 27-frame GIF | 4 | 6 |
| Both together | 9 | 9 |

Nothing was named wrong. These are offline runs of the app's models, not the phone.

**What failed.** Panels 1 to 21 of the comic book all showed the same blob, labelled "unnamed". Drawings were only held in memory, so a reload replaced them with a placeholder, and older versions labelled "not sure" frames "unnamed". **Fix.** Each panel now saves its drawing data, and old "unnamed" panels read "unsure". Drawings already lost cannot be recovered. Several drawings in panels 22 to 33 are still rough or broken; that is not fixed.

### Round 13: lost finger cylinders

**What failed.** Panels showed broken fragments with no finger cylinders. The clean cutout was often not ready when the panel was drawn (the app waited 4 seconds, only for the first panel of a pose, and dropped finished cutouts when the busy background shifted), so a rough color-only drawing was used. A DJ controller was sometimes treated as a held object, and a held mug could be cut out of its own drawing.

**Fix.** Wait up to 12 seconds for every panel; never count the color-only drawing as finished while the cutout is available; keyboards, laptops and screens are not held objects; look again from further back for hands that fill the frame; when the subject is an object, cut out the object.

**Checked** in a slow test browser on frames from the two GIFs, not on a phone. Four of four thumbs-up frames drew with finger cylinders in the final run; a mug came out mug-shaped in 4 of 5.

**Still weak.** Mug handles are often lost and no cylinder rings are drawn on the mug. A repeat panel can reuse a drawing up to 30 seconds old.

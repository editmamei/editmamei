# Changelog

Notable changes to Editmamei are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This changelog starts with the first release published from this repository. Release notes for
earlier versions are preserved in the archived wiki repository's
[releases page](https://github.com/editmamei/editmamei-wiki/releases).

## [Unreleased]

### Fixed

- **The picture of a selection works again in Photoshop on Windows.** Since 2.1.6, `selection_preview` could fail with "General Photoshop
  error" when Editmamei ran inside Claude Desktop, and the picture that comes with `select` was missing. Photoshop was asked to save into a
  folder it could not see.
- **Looking at a selection works when Photoshop keeps very few history states.** With History States set to 3 or less, the picture of a
  selection failed and left a channel named `editmamei-see` in the photo. Its histogram, and `inspect` of the selection, failed too.
  Adding a live effect to a layer that has a masked one failed as well, and left a selection behind.
- **`layer` op=copy_selection no longer copies a whole group.** With something selected and a group named, or selected, Photoshop copied all
  of the group and the answer said that it worked. It is refused now, in Photoshop and PhotoCraft, and asks for one of the group's layers.
- **Closing a photo in PhotoCraft says which other photos have a new id.** PhotoCraft numbers its photos by position, so the ones after a
  closed photo move down one. The answer said nothing of it, and the next edit could reach another photo than the one meant.
- **`plan_edit` says why a photo could not be read.** When the editor was busy with other work, it told the assistant that the photo was
  not open, though it was. The assistant now gets the editor's own reason and can send the checklist again.
- **A chat reply from Editmamei AI ends when someone else signs in to Editmamei Desktop.** On a computer that two people share, the reply
  could go on with the second person's sign-in. The check for Pro ends with its sign-in too.
- **Cloud photos in a chat reply stay with the person who asked.** If someone else signs in to Editmamei Desktop while the assistant is
  working, it no longer looks in their cloud photos or adds a photo to them. This holds with every AI provider.
- **A message that waits in the chat is held when someone signs in or out.** It stays in the chat with **Send now** and **Remove**, and no
  longer goes out by itself for the next person.
- **A long chat with Claude or GPT-6 Luna keeps going in Editmamei Desktop.** After many previews it stopped with "This is more than
  Editmamei AI can read at once", even with much of its memory free. The oldest previews now stay behind when there are too many, and the
  assistant can take a new one. Photos you attached stay with the chat for as long as they fit. You still see every picture in the chat.
- **The chat in Editmamei Desktop shows you the finished picture.** When the assistant is done, the whole photo or design shows in full
  above its reply. Before, it was only a tiny picture among the steps, even when you asked to see it.
- **Graphics, video and sound render from npm and the Claude Desktop extension (Pro).** Both installs came without the render helper behind
  `make_graphic`, `make_video` and `make_sound`, so the three said it was missing, and updating did not help. Editmamei Desktop had it.
- **The Mindsets preview in Editmamei Desktop says the Portraitist.** On the free plan it still showed the mindset's old name, the
  Retoucher.
- **An edit in Photoshop stays on its own photo.** When you clicked another photo's tab during an edit, or another AI app worked in the same
  Photoshop, the rest of the edit or an undo could land on that other photo and still be reported as done on the first. The edit now goes
  back to its photo, and the answer says so. If that photo was closed, the edit stops and leaves the others alone.
- **A PSD is no longer reported as saved when Photoshop stopped and started again during a long save.** The file could be there and hold only
  a part. Editmamei now says that it may be incomplete, and says the same kind of thing for a photo that was being opened or an Action
  that was playing.
- **A long Action in a Photoshop that has quit is no longer said to be still playing.** An Action that stopped part way also no longer
  comes with the advice to try again at once.
- **A photo or new canvas that Photoshop opened is no longer reported as failed.** Photoshop sometimes opens it, reports an error from the
  same step and leaves no photo active, and then every later step failed too. Editmamei now makes the new one active and goes on.
- **A new layer goes into its group in Photoshop, not an older layer with the same name.** With a layer of that name already there, a new
  adjustment, fill, shape or copied selection could stay outside the group while the older layer moved into it.
- **Placing a picture in Photoshop leaves an empty layer in place.** When an empty layer was selected, Photoshop put the picture where that
  layer was, and the layer and its name were gone. A cut-out with a shadow did the same. The picture now goes above it.
- **Grouping the Background layer in Photoshop says what to do instead.** The refusal now names the layer and comes before anything is
  moved. When two names in the list match one layer, it names both.
- **An adjustment layer in Photoshop is no longer turned into an empty smart object.** `smart_object` convert did that and lost the
  adjustment, and `bake` in place and `layer` rasterize said they had made pixels of it. All three now refuse it and say what to do.
- **When Photoshop cannot take back a list of steps, you get the real reason.** A Photoshop that was busy was reported as having dropped the
  earlier state from its history.
- **The answer to `select` says why its picture is missing.** When the picture of a selection could not be made, the answer said nothing of
  it. In Photoshop it also names what could not be cleaned up, such as a saved selection `editmamei-see` in the photo.
- **The steps of `run_steps` follow what you set for your team.** A new canvas in such a list did not start in the editor you chose for
  designs, a sound did not get your loudness, and a plan came without your other choices. An editor or loudness that a step names stays.
- **A design mindset gives the plan of a design however its name is written.** `plan_edit` with `Headliner` or `Brand Keeper` took the call
  for a photo: without Pro you got the plan of a photo edit, and with Pro it asked which photo.
- **Changing the edge of a vignette that lightens no longer turns it dark in PhotoCraft.** One made by hand there became a dark one when
  only its feather or midpoint was changed. Giving an amount still makes it darken.
- **A cut-out says when something was left behind.** If the temporary document or a shadow layer could not be removed after
  `place_image op=cut_out`, the answer now names it, so that you can close or delete it. In GIMP the answer also gives the shadow layer the
  name it really got when its name was taken.
- **The check of an edit names strong colors rightly.** A red cup that should be white was called orange, a dark blue one purple and some
  orange ones yellow. Slight tints keep the names they had.
- **PhotoCraft says in a proper sentence that a layer can't be painted, filled or retouched.** One refusal read "PhotoCraft apply the image
  tos pixels". It now says which kind of layer it is, that only a pixel layer can take the edit, and what to do.
- **With "Allow all", saving a photo from PhotoCraft in the chat asks nothing when the file goes to PhotoCraft's own output folder.**
  Editmamei Desktop still said each time that the file was outside your working folder. Replacing a file still asks.
- **Editmamei AI can take back an edit in GIMP when Photoshop is your default editor, and the other way round.** The chat in Editmamei
  Desktop gave it the tools of the default editor. It now goes by the editor that the photo is open in.
- **Remote control says when a list of steps did nothing at all.** An AI app that had asked to go on after a failed step was told that
  the call worked, also when every step had failed.
- **An edit keeps its mindset when Editmamei AI marks the subject.** The chat in Editmamei Desktop could pick another mindset halfway
  through the same photo, when the assistant worded your request a little differently the second time.
- **Details on a question in the chat shows what your yes runs.** With Editmamei AI, the card in Editmamei Desktop showed the short step
  that the assistant asked for, not the full one with all of its settings.
- **What you marked on a photo in the chat is still there when you come back.** In Editmamei Desktop, marks that were not sent yet were
  lost when you opened another screen, such as Settings. The chat also stays where you were reading.
- **The chat says what it found in your cloud photos more exactly.** In Editmamei Desktop, the newest exports are in the list when you
  ask for your newest photos. The assistant hears when an album was too long to look through, and no longer that photos were left out
  when none were.
- **The chat runs no step that was cut off in the middle.** When a reply from Claude reached its length limit inside a step, Editmamei
  Desktop ran it with the settings that had come so far. The assistant is now asked to send the whole step again.
- **Editmamei Desktop says when Pro did not load.** With an active license whose Pro tools were missing, it showed "Free" and offered an
  upgrade, or said that a restart would load them when they were not downloaded. Plan and license now says what is wrong, and **Try again**
  downloads them.
- **The setup steps in Editmamei Desktop ask for one AI, not two.** You need an AI app or the chat, not both, so they are one step now. It
  is done when either is ready, and says which.
- **Home in Editmamei Desktop no longer stays on "Checking whether Photoshop is open..."** That happened when the editing engine had stopped
  and the chat started it again.
- **A system keychain that can't be read is no longer taken for a sign-out.** The chat in Editmamei Desktop said that your sign-in had ended,
  and the plan could read as one without cloud photos. The chat now says that the keychain could not be read, and you can try again.
  Remote control looks at the keychain again after a few minutes. Before, it showed this computer as not added until you restarted the app.
- **Check for updates ends when the update server does not answer.** After 30 seconds Editmamei Desktop says so, and you can press it again.
  Before, its buttons could stay grey until you restarted the app.
- **The question before you sign out goes away when someone else signs in to Editmamei Desktop.** So does the reason why an earlier try
  did not work. When only the computer's key could not be deleted, the app no longer says that the computer is still in your account.
- **A problem report can be sent while the editing engine hangs.** **Send report** in Editmamei Desktop waited for the engine without an end. The
  report now goes without the engine's part after 10 seconds, and keeps the app's log when the engine's answer can't be read.
- **A photo from your account is never left cut off.** When Editmamei Desktop or the computer was shut down while a photo was on its way,
  the part that had come stayed under the photo's name. The photo now gets its name once all of it is there. This is for **Open in**, the
  chat and remote control.
- **Downloading several cloud photos never replaces a file.** A file that got a photo's name while it was downloading was written over. The
  photo is now saved beside it, with a number.
- **Photos with names like `con.a.jpg` can be opened from your account.** Windows keeps such names for itself, so they now start with `_`.
- **Every earlier photo folder stays with the person it belonged to.** Editmamei Desktop remembered only the last one. On a computer that two
  people share, the photos in an older folder could be offered for the account of the other one.
- **Editmamei Desktop says why an account takes no more new computers.** After too many in a few days it only said "Editmamei Connect did not
  add this computer. Try again." It now shows the reason, and when to try again.
- **Cancel keeps the photo folder off, also just after you signed in in the browser.** Editmamei Desktop switched it on all the same while it was
  still adding the computer.
- **Another computer keeps Remote control when this one can't start it.** Editmamei Desktop took it over before the editing engine here had
  started, so a failed start left neither computer with it. The sign-in in your browser now comes after that start too.
- **Closing the window no longer ends Editmamei Desktop while Remote control is still coming back after an update.** Between two tries to turn
  on it counted as off. The app now stays beside the clock.
- **A photo that is open in another program no longer keeps the photo folder busy.** When it was deleted in your account, Editmamei
  Desktop tried every 2 seconds to move it to the Recycle Bin and told you nothing. Cloud photos now names the file, and it goes once
  the other program lets go of it.
- **The copy of a raw photo no longer stays on your disk for good when Photoshop takes too long to open it.** With Remote control, each
  such try left a copy of the photo in the temporary folder. Copies older than a day now go when the next raw photo is opened.
- **An AI app hears why a design in Photoshop was cut short.** Over Remote control it was told only that the design may be half finished. Now the
  reason comes first.
- **Remote control tells you of an open photo that was closed without being kept, also when others stayed open.** When one of several
  disappeared from PhotoCraft with edits in it, nothing was said.
- **Steps run over Remote control can answer in full.** An AI app that asked for everything each step said got the words and pictures, but
  not the numbers and names beside them.
- **The steps for Remote control say why the folder buttons are off while it starts.** A folder you just added also no longer goes away for a
  moment, and the keyboard stays at the button after **Leave it there**.
- **Turning on Pro after a plan in the chat needs no restart by hand.** Editmamei Desktop asked for one although the free plan for an edit had
  changed nothing.
- **An update that Editmamei Desktop found by itself is offered also when Check for updates fails meanwhile.** It was dropped until the next
  check.
- **Installing an update right after a reply saves that reply first.** Editmamei Desktop said that the chat was saved a moment before it was.
- **The icon of Editmamei Desktop is clearer in Linux launchers that show it at 48 or 64 pixels.** The packages now carry the simpler drawing
  for that size too.
- **PhotoCraft says why it can't open a photo from another drive or folder.** A JPEG, PNG or PSD outside the folders PhotoCraft may read got
  a raw error. Now `open_photo` and `place_image` name those folders and say what to do: move the file, or allow its folder.
- **A raw photo that LibRaw can't read no longer opens as colored noise.** A Nikon high efficiency NEF did, and the answer said that it
  worked. It is now refused, and so is any raw file that is cut off. A Nikon raw with a little damage is refused too.
- **Good iPhone ProRAW photos open through Remote control.** Some were refused as unreadable, though nothing was wrong with them.
- **A new canvas with a name or a colored background opens when your designs are set to GIMP.** GIMP can't start one, so the call was
  refused. It now starts in another editor you have, and the answer says which.
- **A search for Photoshop that hangs no longer holds up your other editors.** Each step of it now has a time limit, and the search goes on
  with the usual folders.
- **The check of an edit says when one change can't make a white thing white.** A white cup lit warm inside and cool outside is without a
  color in one part and yellow in another. The assistant is now told both, and to correct only the yellow part.
- **GIMP says plainly why it can't copy a layer that has live edits.** It names them and the two ways on: bake the layer first, or put the
  new edit on the layer itself.
- **Going back to a checkpoint without naming one takes the newest in PhotoCraft too.** It was refused there. `inspect what=history` now
  lists the checkpoints made in this session, and closing any photo clears that list.
- **PhotoCraft takes a file with `%20` or the like in its name.** Such a name was refused, as in Photoshop, which reads it as another
  name. PhotoCraft reads it as written. This also holds for mask, LUT and raw files there.
- **`develop op=open_raw` in PhotoCraft keeps to the folders PhotoCraft may read,** as `open_photo` does on a raw file. It read a raw file
  anywhere on the computer. Outside those folders it now says which they are and what to do.
- **You see a very large photo in PhotoCraft again.** Over 67 megapixels `preview` and `selection_preview` failed, because PhotoCraft's
  own preview stops there. The picture now comes from an export, made small. It takes longer and more memory.
- **Clarity goes below 0, which softens, in Photoshop and PhotoCraft.** `add_adjustment type=clarity` refused it in every editor. GIMP can
  only add clarity, so there it says so and names `surface_blur`.
- **`status` no longer says "connected" when the editor did not answer.** It says "not answering". When Photoshop has run out of room for
  its own controls, it also says that Photoshop has to be started again.
- **A Photoshop that was started without a screen is named as the reason for no answer, on Windows.** When a Remote Desktop session is
  closed or no monitor is connected, Photoshop can start and never answer. You were told that it may be starting, be busy or have a dialog
  open. Now you are told to connect a screen and open Photoshop again.
- **A license key that is no longer accepted is named as the reason.** When Pro did not unlock because the license server had turned the
  key down, `status` blamed an AI client that restarts too fast, and a restart never helped. It now says that the key is no longer
  accepted and which key to use. `editmamei license` also no longer says "offline" when the server was reached and turned the check down.
- **A selection change that leaves nothing is no longer saved as a selection in PhotoCraft.** `modify_selection` with `save_as` saved an
  empty selection when the change left nothing, such as a contract larger than the selection, and said that it worked. It now says that
  nothing was left and saves nothing. The current selection, and a saved one of that name, stay as they were.
- **Black-and-white and palette masks can be imported in PhotoCraft.** `saved_selection` with `op=import` took only PNG masks of 8 bits or
  more per channel. It now also takes gray ones of 1, 2 and 4 bits and ones with a color palette, which many programs write for a plain
  mask.
- **`run_steps` takes the photo once for all its steps.** A `document` given beside the steps was ignored without a word, so the steps
  worked on whichever photo was current. It now goes to each step that names none, up to one that opens a photo. With `on_error=rollback`
  it is refused, as a step with its own `document` is.
- **Cropping a folder of photos keeps the subject in the frame (Pro).** `batch` always cropped around the center, which could cut off the
  main thing in a photo. It now finds the subject of each photo and keeps it in, and the answer says where each crop went. Where no subject
  is found, the crop is centered as before. In Photoshop a folder with a crop runs photo by photo, which takes longer.
  A run given `atn_path` or `source_aspect` still has one centered crop for all.

## [Editmamei Desktop 0.12.8] — 2026-12-30

### Added

- **Cloud photos in Editmamei Desktop is the same Photos page as in your browser.** Albums, search, sorting, renaming, the trash and your
  storage are in the app now, and new things on that page reach the app without an update.
  - Look at a photo large, go from one to the next, and choose several at once to download, trash or put in an album.
  - Drop photos on an open album to add them to it. Links to share are still made in your browser.
- **A button in the chat of Editmamei Desktop chooses one of your cloud photos.** It is beside the one for files, and the photo goes with
  your message.

### Changed

- **The chat and Cloud photos in Editmamei Desktop need only your sign-in.** You no longer have to add the computer to your account first.
- **Editmamei Desktop looks for a new version once a day while it stays open.** Until now it looked only when it opened. The
  setting is now called "Check for app updates" and turns both off.

### Fixed

- **A message you have not sent stays in the chat box when you go to another screen.** Its attached files stay too.
- **The chat saves a photo from PhotoCraft at the first try.** It no longer names a folder that PhotoCraft may not write to.
- **The chat no longer asks for file access because of a path's or a layer's name.**
- **Home says that an editor may still be starting,** instead of saying that it is closed, and turns to ready by itself.
- **Check again shows that it is looking.**
- **`editmamei-engine` starts from a terminal on Linux.** The copy that the packages put in `/usr/bin` could not find the
  engine.

## [Editmamei Desktop 0.12.7] — 2026-12-30

- **Editmamei Desktop runs Editmamei Engine 2.2.2.** The changes of 2.2.1 and 2.2.2, below, are in the app too.

### Added

- **The chat in Editmamei Desktop reaches your cloud photos.** Ask for a photo by its name or album and the chat opens it in your
  editor. It can add a finished file to your cloud photos too, and always asks you first.
- **GPT-6 Luna is in the chat of Editmamei Desktop.** Signed in to your account, you can pick it beside Inkling and Claude Haiku.

### Changed

- **New models reach Editmamei Desktop without an update.** The app now gets the list of Editmamei AI models from your account, so a new
  one shows up by itself. When the model you use is taken away, the chat asks you to choose another and never switches by itself.
- **The chat in Editmamei Desktop starts new people on Claude Haiku.** The model you already picked stays.
- **The editor setting is now called "Editors to use".** It offers the editors on your computer, PhotoCraft among them, and says when the
  one you chose is missing. The default editor says when it is left out.
- **The chat in Editmamei Desktop turns a few requests down.** It doesn't make a real person look nude or sexual, fake a picture,
  a video or a sound to deceive or harass, make false papers, or take a watermark off somebody else's photo. Everyday photos of
  people are edited as before.

### Fixed

- **Cloud photos in Editmamei Desktop shows far fewer photos without a picture.** The app now makes the missing small picture of a JPEG,
  PNG or WebP of up to 40 MB, on a Mac of a HEIC too, and your account keeps it, so the web page shows it as well.
- **The chat in Editmamei Desktop no longer sends anything while there is no photo editor to work in.** It used to send your message, which
  could use credits, though no edit could happen. Now it says what is missing, helps you get an editor, and offers the web chat, which needs none.
- **Cloud photos in Editmamei Desktop no longer lists the photos of the person who was signed in before you.** When the computer is still
  in another account, Cloud photos and the chat now say so, and how to use your own there.

## [2.2.2] — 2026-12-30

### Changed

- **The engine can use only PhotoCraft.** The `editor` setting takes `photocraft` now, in `config set editor` and in `EDITMAMEI_EDITOR`.

### Fixed

- **Choosing only Photoshop or only GIMP now leaves PhotoCraft out too.** A choice you saved earlier now does what it says, also with
  `EDITMAMEI_EDITOR` and the `@editmamei/photoshop-mcp` and `@editmamei/gimp-mcp` packages.

## [2.2.1] — 2026-12-30

### Changed

- **Naming the kind of photo and saying exactly what you want takes less of your AI.** When every point of the checklist can
  be measured, planning the edit no longer sends the list of all mindsets too.

### Fixed

- **A red cup on a light table no longer passes as white.** When a good part of a place that should be white has a color of its
  own, the check now asks for a look instead of deciding. A white cup with tea in it gets a look too, where it was called colored.
- **A mindset's corrections no longer undo what you asked for (Pro).** Ask for a darker photo or for less color, and the mindset
  leaves out its own correction that would brighten it or bring the color back.
- **"Keep it as it is" counts without a marked place too (Pro).** A mindset no longer adds its own changes to the light or the color
  when a point of the checklist says that something stays as it was, also when it doesn't say where. It still protects the
  lightest and darkest parts from losing detail. The answer to the checklist says that such a point can be measured once it
  has a place.

## [Editmamei Desktop 0.12.6] — 2026-12-29

- **Editmamei Desktop runs Editmamei Engine 2.2.0.** The changes of that version, below, are in the app too.

### Added

- **Home in Editmamei Desktop shows your team.** Eight experts, from the Director to the Producer, each with a card that says
  what it does and how it works on your computer now. A card opens a page with more. One line on top says that everything is
  ready, or what is wrong and the button that fixes it. A new install sees the setup steps there until it is set up. They are
  also in Settings, under "Setup and repair", with the engine details and Repair.
- **Home says how to start.** Three steps go from opening a photo to saving it, and a list of things to ask for shows what your
  team can do in your editor. Click one to put its words in the chat; nothing is sent until you press Send.
- **Remote control shows the way, step by step:** the folders, turning it on, and then what to do on your phone or other
  computer, with a code to scan and the words to look for in the chat. If a folder is still to choose,
  the button asks for it and then turns Remote control on. The other choices are under it, each with what it is set to.
- **Set how each expert of your team works.** Their pages in Editmamei Desktop have a few settings each: what the Retoucher may
  remove, how strong the Colorist's edits are, how strict the Critic is, and your usual fonts and colors, video shape and
  length, and music style. New designs can start in another editor than your photos. What you ask for always comes first, and
  with nothing set your team works as it did. The Critic never leaves out a warning, however relaxed. From the command
  line: `editmamei config set team.strength light`.
- **The Director tries the mindset you choose first** when your words leave the look open.
- **The Desktop chat works from a general plan without Pro.** Ask for a better photo without saying how, or for a new poster,
  and the chat starts from the general plan and its checks. Only other AI apps got it before.
- **Cloud photos in Editmamei Desktop opens, downloads and adds photos, on Windows and on a Mac.** You no longer need the photo
  folder for it. Add photos with the button or drop them on the page, up to 100 MB each, and download any photo to a place you
  choose.
- **Desktop asks which editor opens a cloud photo.** "Open in..." lists the ones on your computer, out of Photoshop, PhotoCraft
  and GIMP, when there is more than one, and the photo opens in that editor's own window. It used to open every photo in your
  default editor, and GIMP or PhotoCraft could have it open with no window to see.
- **Cloud photos work on several computers of one account in Editmamei Desktop.** Adding a second computer used to end them on
  the first, with advice to check its clock. Now each keeps its photos. Remote control is on one computer at a time: turn it
  on where you want it, and Desktop names the computer it leaves and asks first.
- **Desktop shows the name of your plan** in the corner of the window and on the Account and Plan pages, as your account gives it.
- **Remote control comes with Pro.** Edit the photos on your Windows PC or Mac from your phone, with Photoshop or PhotoCraft
  doing the work there. The Plan page in Editmamei Desktop lists it, the Remote control page says what it needs, and
  "Upgrade to Pro" opens Pro on the pricing page.

### Changed

- **Mindsets are on the Director's page in Editmamei Desktop.** Everything the tab had is there, and leaving with an unsaved mindset asks
  first.
- **Edits in the Desktop chat look natural.** "Make it better" or "warmer" is now a small step, without the hard contrast,
  halos and neon color it could bring. Ask for a strong look and you still get one.
- **Remote control in Desktop is as you left it after an app update.** If it was on, it turns on again when the app is back.
  If it was off, it stays off. An update that was not installed changes nothing either. This starts with the update after
  this one, so turn it on yourself this time.
- **If an AI app is working on your computer when you install an update, Desktop says so first,** and what becomes of its
  photos.
- **Desktop looks for an update also when Windows or macOS starts it without a window,** if you let it check when it opens.
  The menu of its icon then says that there is a new version.

### Fixed

- **A notice above the Desktop chat no longer hides the message box.** The chat took the height of the whole window, so it covered
  the end of the notice and you had to scroll down to type.
- **Before and after pictures show in the Desktop chat.** Ask to compare in GIMP or PhotoCraft, and both pictures are there side by
  side. They used to be only in the list of steps, while the answer said "[image]". The pair shows what adjustments and live
  filters did; a crop or a retouch is in both.
- **The dropdowns in Desktop's mindset builder stay inside the window.** Long choices wrap onto more lines, where they used to run
  past the edge.
- **Desktop says why it is not let in.** When another computer has taken Remote control over, or this one was taken out of your
  account, the page says so and has a button to go on. You don't have to forget the computer first any more.
- **Remote control plans a new poster, flyer or ad while photos are open.** It used to refuse, or to plan the open photo
  instead.
- **Desktop finds the GIMP you chose.** With a GIMP path in your settings, the app could say that GIMP is not on your computer
  while your AI was editing in it.

## [2.2.0] — 2026-12-29

### Added

- **Every edit starts with a checklist and ends with a check, for everyone.** Your AI hands `plan_edit` a point for each thing
  you asked, also for a small edit. A review and every save then say which points are met. No Pro needed, in Photoshop,
  PhotoCraft and GIMP.
  - Measured points: a thing that should be white or gray, brighter or darker, warmer or cooler, more or less color, a part
    that must stay as it was, the shape or size of the picture, and the words on a design. Your AI judges the rest by eye.
  - It also tells of damage nobody asked for: a new color cast, washed-out whites, gray blacks, and text that runs off the
    page or over other text.
  - Photos that must match can share one list (`documents`), and each is compared with the first.
  - It only reports. It never stops a save and never changes the photo.
  - The Desktop chat does it too, in Plan mode and with every model that can use tools. The list and the check show as their own cards.
- **Put a person or a thing from one photo into another in one call.** `place_image` `op=cut_out` takes it out of a file or
  another open photo, which stays as it is, and places it as a layer with a mask you can still change. Editmamei works out
  the size and place when you don't give them. A side that its own photo cuts off goes to the edge, and `shadow` puts a soft
  shadow on the ground under it. In Photoshop, PhotoCraft and GIMP.
- **PhotoCraft and GIMP select things by name or by a box in the free edition.** `select` with `mode=named_object` or
  `mode=object` works there without Pro, on your computer, and so does everything that names a thing. GIMP also selects the
  subject and the sky, which it could not do before. The model that does it adds about
  23 MB to Editmamei.
- **An edit that washes a photo out says so.** After a change to the light or color, Editmamei compares the photo with how it
  started. If much more of it is near white, or its blacks have turned gray, the answer says so with the numbers, and your AI
  can put it right.
- **A general plan for a good edit, for everyone.** Mindsets are part of Pro. Without Pro, `plan_edit` now answers with a
  general plan, a critique to run and the measurements to check the edit by, instead of only saying that it needs Pro. A
  poster, a flyer or a schedule gets one for designs. It also answers with several editors open and no photo named.
- **Four mindsets for designs (Pro).** The Headliner makes posters and flyers for events, the Typographer covers and
  invitations, the Brand Keeper ads and posts for a business, and the Wayfinder menus, schedules and other pages people look
  something up on. Each works in its own way and has styles of its own. The Art Director makes any other design, and a photo
  edit never gets one of the four. In Photoshop, PhotoCraft, GIMP and the Desktop chat.
- **A new design no longer starts from the same layout each time (Pro).** The plan for a poster, a cover, an ad or a menu offers
  two or three layouts that fit your words, and starts the next one from others where more of them fit. A layout you describe
  yourself comes first. To know which ones it offered last, Editmamei keeps their names in a small file on your computer
  (`~/.editmamei/layouts.json`). The file holds nothing else and is never sent to us. In Photoshop, PhotoCraft, GIMP and the
  Desktop chat.

### Changed

- **`make_graphic` builds a page with no photos in your default editor** when the call names none. With several editors it
  used to ask which one.
- **The Retoucher mindset is now called the Portraitist,** because your team has a Retoucher. A mindset you tuned from it keeps
  working.
- **A histogram shows what it measured, in a shorter answer.** `get_histogram` with a region now comes with a small picture of
  that region and its average color, so your AI can see that it measured the plate and not the table. The histogram has 32
  counts; `bins` 256 gives one per level. In Photoshop, PhotoCraft and GIMP.
- **`select` with `mode=subject` takes the whole subject in PhotoCraft.** It used to be found by color and contrast, which
  left parts out and took in what was behind it.
- **A new selection of a person or a furry animal in PhotoCraft and GIMP follows hair and fur,** by name, by a box or as the
  subject.
- **`status` is much shorter.** It says which editors are connected and what is open. The list of every tool is now in
  `tool_guide`, called with no fields.
- **Your AI is told more clearly when to work in a mindset and how to start a design.** A job with a look of its own, such as a
  headshot or a photo for an ad, now calls for a mindset. A request that spells out its edits still gets exactly those. A new poster,
  flyer or ad starts with a plan made for designs (`plan_edit` with `job=design`), then `make_graphic`, where they are there.
  So does one made around a photo, such as a book cover, or one you describe in full. The description of
  `new_canvas` says so too, and the `document` field of `plan_edit` says that a new design has none yet.
- **Curves, levels and exposure say what each does to dark areas,** so your AI opens shadows without turning blacks gray.

### Fixed

- **Opening the shadows with exposure no longer darkens the photo.** The description of `gamma` had it the wrong way round for
  exposure: above 1 brightens, as in levels. In GIMP, where levels does it, the gamma was turned around too.
- **GIMP finds a font you install while it is open.** It read the fonts once, when it started, so new text could not use the font
  until the next start.
- **A comparison in GIMP says what its pictures don't show.** `compare` now tells when a filter could not be drawn, and when there
  are no pictures because previews are turned off.
- **Text in PhotoCraft no longer disappears when its letters are too big for its box.** The box now grows with the text, unless you
  give a height in the same call: then the answer says that the text does not fit. In Photoshop, the answer says when none of the
  text shows.
- **Text changed and moved in one call lands where it should.** Centered text now sits in the middle of the box you give, not with
  its first letter at the box's left edge, and the answer says where the text is after the move. A box may say where it goes
  as well as how large it is. In Photoshop, PhotoCraft and GIMP.
- **A shape in PhotoCraft can be recolored.** `fill` with `op=color` refused every shape, saying it was a gradient.
- **A shape that hangs over the edge of the canvas goes where you send it in PhotoCraft.** Moves and resizes were worked out from
  the part inside the canvas, so it landed in the wrong place.
- **PhotoCraft names the sides of a box.** Where a layer or a selection is came back as four bare numbers, which an AI could read
  as two corners. It now says x, y, width and height, as in Photoshop.
- **A hazy edit is noticed sooner.** The note that an edit turned the blacks gray stayed silent for some edits that looked hazy.
- **What a photo cuts off at its edge is selected right up to that edge in PhotoCraft.** A strip a few pixels wide was left
  out.
- **`replace_last` no longer takes back the wrong step.** After an edit that failed half way it could undo what that edit had
  left behind instead of your assistant's last finished one. It now changes nothing and says why.
- **A license key that is no longer active is called that.** `editmamei activate`, `editmamei license` and the Plan and license
  page in Desktop used to show an error number, or to blame the internet connection. They now say where to find the key to use.
- **The usage statistics count edits made in PhotoCraft.** The totals a session reports (edits made, files saved) left them
  out. Nothing new is sent; [the privacy page](docs/privacy.md) lists every field.

## [Editmamei Desktop 0.12.5] — 2026-12-27

### Added

- **Remote control in Editmamei Desktop works on a Mac.** Ask for an edit on your phone or another computer, and your Mac
  makes it, on the photos in the folders you share. Choose Photoshop on the Remote control page to have it done in the
  Photoshop you have open, also on the photos that are open there unless you switch that off; otherwise PhotoCraft does it.
  It goes on with the window closed, and it can start by itself when you sign in to your Mac. macOS may ask whether
  Editmamei may control Photoshop: allow it. As on Windows, it is there for accounts whose plan includes it. The photo
  folder is on Windows only.

### Changed

- **Editmamei Desktop runs Editmamei Engine 2.1.6.** The changes of that version, below, are in the app too.

### Fixed

- **The photo folder in Desktop leaves hidden folders alone.** Folders like `.thumbnails` no longer become albums in your
  account. One that is an album already stays one.
- **Choosing Documents, Desktop or Downloads as the photo folder makes a new folder inside it.** So does a folder that holds
  one of them. Desktop no longer offers to add everything in there to your account. One that was your photo folder before
  can still be it.
- **Desktop opens its window again after an update.** When Windows had started the app, it came back out of sight after an
  update. Remote control, if you had set it to start with Windows, turned itself on again even if you had just turned it
  off. Now the window is there, and Remote control waits for you.
- **A switch in Desktop goes back when your choice was not saved.** On the Remote control page and for the photo folder it
  stayed as you had clicked it, so it could look on while it was off.

## [2.1.6] — 2026-12-27

### Changed

- **Your assistant finds a photo in one step.** `list_folder` looks through a folder and the folders inside it, and
  `find` takes your own words: part of a name, a date, a type, a keyword. It says what each photo is: pixel size, date
  taken, camera, stars and keywords. With `sheet` it shows up to 20 photos small in one numbered picture. For this it
  now reads the photos themselves, where it used to read names and sizes only. It never gives a photo's GPS
  position, and it doesn't download photos that are only in the cloud.
- **A call that is slightly wrong now runs instead of failing.** Editmamei reads a field given under another name,
  fills in what the photo itself can tell (a size, a free name, the newest checkpoint), and takes another route where an
  editor lacks a setting. The answer lists each change in `adjusted`, and anything you didn't get in `not_done`.
- **The tool list is shorter and says what each action needs.** Your assistant reads the whole list with every message.
  It now says each thing once, is about a sixth smaller, and names the fields an action can't go without. It no longer
  mentions fields, values or tools that the editor in use doesn't have, which shortens it most in
  GIMP. `tool_guide` still gives every range and default.
- **A selection comes back with a picture.** `select` answers with the photo, the selected part washed red, and the share of
  the photo it covers, and it says so when that is nothing or everything. Your assistant sees a wrong selection before it
  edits with it.
- **A call that can't run says what to send.** Where the engine can work it out, the refusal ends with a whole call that
  works. File names, deletes and other steps that need your say are never decided for you.
- **A text can be changed and moved in one call.** `text` `op=set` now takes `at` with another change: the text is changed,
  then put there.
- **An edit can name what it is for.** `on` takes a thing in the photo, like "the red car", "subject", "background" or
  "sky", and `not_on` everything but it. Editmamei selects it, makes the edit and puts your own selection back, in one
  call. When the thing isn't found, or several fit and the call doesn't say which, nothing changes and the answer says
  so. It works for `add_adjustment`, `add_effect` and a new `layer_mask`, in Photoshop and PhotoCraft. PhotoCraft always
  knows "subject", "background" and "sky", and other things where `select` can find them by name.
- **Trying another value takes one call.** `replace_last` takes back the last edit and makes the new one in its place. It
  only ever takes back your assistant's own last call of the same tool. When the new one fails, it puts that edit back, or
  says that it couldn't. In Photoshop and PhotoCraft; GIMP has no undo that Editmamei can use.
- **An edit answers with a picture of the result.** Your assistant used to ask for it in a call of its own. A repair shows
  the part it repaired, undo and redo list the layers, and a list of steps shows one picture at the end. With previews
  turned off there are none.

### Fixed

- **A curve with many points no longer fails in Photoshop and PhotoCraft.** Photoshop takes 16 points and answered a longer
  curve with "a program error"; PhotoCraft takes 19. A longer curve is now thinned to that, and keeps its shape.
- **"Background" still finds that layer once it is unlocked.** PhotoCraft calls it "Layer 0" from then on, as Photoshop does
  when you unlock it yourself, and the next edit of it failed. In PhotoCraft and GIMP, an edit now also finds a layer when
  only the capital letters of its name differ, as Photoshop already did. In those two, deleting or merging a layer still
  needs its exact name.
- **The Background can be moved in PhotoCraft.** It was refused, though it could be turned and scaled.
- **Undo in Photoshop takes back what it can.** Asked for more steps than there were, it undid nothing.
- **Deleting a checkpoint in Photoshop never changes the photo.** Deleted right after going back to it, it took the photo
  back to how it was opened. That checkpoint is now kept until the photo is edited. The first edit after going back to a
  checkpoint can now be undone.
- **A second live effect on a layer no longer lands in the wrong place.** Photoshop and PhotoCraft give all of a layer's
  live effects one mask, so one meant for a selection went where the first had gone, or over the whole layer, and the
  answer said it had worked. An effect that can't land where it was meant to is now refused, and the answer says how
  to make it: `bake` first, or `add_effect` with `on_copy`. The vignette and `develop` are refused in the same way, and in
  PhotoCraft also relight and clarity.
- **A new adjustment in Photoshop says rightly whether it is clipped, inverted and in a group.** The answer said no to each,
  though the layer was right.
- **An adjustment clipped to a layer in Photoshop stays clipped when that layer is copied or repaired.** Photoshop let go of
  it, and it then changed everything below.
- **A second repair of the same layer in Photoshop shows.** It goes on the copy the first repair made, where it used to land
  hidden underneath it.
- **The shape of a layer can be added to, taken from or crossed with a selection in Photoshop.** It always failed.
- **Photoshop's Background keeps its name when an edit unlocks it.** It became "Layer 0", and the next call that named it
  failed. Healing on a copy no longer unlocks it at all.
- **Undo works after asking what is selected in Photoshop.** Reading the selection left steps of its own in Photoshop's
  history, and the next undo refused.
- **A Photoshop that is busy for a moment no longer fails your edit.** On Windows, Photoshop turns a call away while a dialog
  is open or it is still working. Editmamei now tries again for up to 5 seconds, and for up to 30 seconds after a step that
  took too long. It also waits before it reports a slow save or open as failed.
- **A recorded Action that runs past 2 minutes no longer ends in a bare timeout.** In Photoshop, Editmamei waits up to 30
  seconds more, then says whether the Action finished, stopped and why, or may still be playing, so it isn't played twice.
  When it can't tell, it says that too.
- **Hidden layers and AI selections work the same when Photoshop is not in English.** Changing the opacity, or moving or
  resizing a hidden layer, now shows the layer and tries again, and a refused Select Subject, Select Sky, Focus Area or
  Sky Replacement says what to do next. Both looked for Photoshop's English error text; they now read its error number.
- **Select Sky and Select Subject in Photoshop give the real reason when they find nothing.** A hidden or empty layer is
  named, where it used to say that Photoshop lacked its sky model. Both now read the lowest visible layer with a picture in
  it, and no longer show a hidden layer while they look.
- **On a Mac, Photoshop is started when it is closed but something with its name still runs.** Photoshop Elements, a leftover
  helper, or the Photoshop of another person signed in to the same Mac used to count as yours.

## [Editmamei Desktop 0.12.4] — 2026-12-27

### Added

- **Signing in to Editmamei Desktop turns Pro on.** If you bought Pro with the email of your Editmamei account, you no longer
  need to paste the license key. If you are signed in already, it turns on when the app starts. Signing out turns it off on
  that computer and frees its place. Pasting a key still works, with or without an account, and Pro you turned on that way
  stays on when you sign out.

### Fixed

- **The photo folder in Desktop asks before many photos go, also when they go a few at a time.** It counts the photos that
  were deleted in your account over the last 24 hours, and a question it asked stays until you answer it.
- **Photos in the Desktop photo folder stay when your account gets a new photo storage.** The folder turns itself off, keeps
  what was downloaded, and asks before those photos go to your account.

## [Editmamei Desktop 0.12.3] — 2026-12-26

### Changed

- **Turning on Cloud photos or Remote control right after signing in no longer asks for a second sign-in.** Later on, the
  browser opens for a fresh one.
- **A folder that already has photos in it can be your photo folder.** Desktop says how many there are and asks before any
  of them goes to your account. It also offers a new folder inside it.
- **The Desktop chat asks before it spends Adobe credits or changes the settings file a raw photo already has.** Both
  now ask in every approval mode. For a settings file, that is once per photo and chat.
- **Signing in to Editmamei Desktop ends on a proper page.** The browser tab says whether the sign-in worked once Desktop
  has it, and Desktop comes back to the front.
- **Desktop updates are tied to their version.** The app installs an update only when its signature names the version it
  was offered.

### Fixed

- **A photo folder that another program keeps in its own cloud is refused with that program's name.** The error ended in
  "Access is denied" and did not say which program had the folder.
- **A photo deleted in your account goes to the Recycle Bin on this computer.** The Desktop photo folder deleted the
  downloaded copy for good. If there is no Recycle Bin, or no room in it, the file stays, and Cloud photos says so.
- **The Desktop chat asks before replacing a file, however the assistant words the call.** The card for closing a photo
  also says when it is saved first, and the card for a mindset says when one is saved or deleted.
- **Chats with a model on your own computer connect straight to it,** also when the system uses a proxy.
- **Problem reports and diagnostics shorten more kinds of paths to the file name,** such as folders with an apostrophe or
  parentheses in their name. The Diagnostic detail switch in Desktop now says what the error text can contain.

## [Editmamei Desktop 0.12.1] — 2026-12-25

### Changed

- **The Desktop chat starts a mindset edit right away in Edit mode.** The plan ended by asking for a go-ahead, also
  after you had asked for the edit. In Plan mode it still checks with you first.
- **A problem report from Editmamei Desktop says more about your setup.** With diagnostics on, it also has your plan,
  whether a license key is active (never the key), your main settings, and which AI provider and model the chat uses. A
  model you named yourself is sent as `custom`. "See exactly what's sent" shows all of it before you send.
- **Editmamei Desktop has the new logo.** It runs Editmamei Engine 2.1.5.

### Fixed

- **Editmamei Desktop knows PhotoCraft.** Home said that no photo editor was found when PhotoCraft was the only one.
  Home, the chat and Cloud photos now name it. "Check again" also finds an editor you installed while the app was open,
  and says when the engine needs a restart to use it.
- **Editmamei Desktop shows the plan you are on.** On the free plan the sidebar could say Pro, and Mindsets opened a
  form that could not be saved. The sidebar now says Free and opens Plan and license, and Mindsets shows a preview. The
  chat no longer tries Pro tools the free plan does not have.

## [2.1.5] — 2026-12-25

### Added

- **Posters and videos work in PhotoCraft (Pro).** A design becomes a new layered PhotoCraft document, and a photo open in
  PhotoCraft can go into a design or a video.
  - `make_graphic` keeps text and flat boxes editable when PhotoCraft draws them as the design does. The rest becomes
    pixels, and the result says which.
  - With more than one editor installed, `editor` says where to build.

### Fixed

- **Text in a centered button sits where the design puts it (Pro).** `make_graphic` could build it too high in Photoshop.
- **Designs and videos leave nothing behind in Photoshop (Pro).** In 2.1.4 they could still add a few hidden controls each
  time, which slowed a very long session.
- **A Photoshop effect after an adjustment goes to the photo.** With an adjustment layer selected, a vignette reported
  success but changed nothing and turned the adjustment into an empty layer. Sharpening and other effects failed or did
  the same, and `develop op=adjust_layer` did too. They now go to the photo layer below, and the result says so. If more
  than one layer could be meant, or you name an adjustment layer, nothing is edited and the answer says what to name.
- **PhotoCraft or GIMP works as your only editor, with nothing to set.** Without Photoshop, a photo was still sent to
  Photoshop unless you chose another default editor. On Linux, PhotoCraft alone had the same trouble with GIMP.
- **A selected Clarity layer no longer stops other Photoshop steps.** Selecting an object, sharpening and some layer
  checks failed with "Internal error".

## [2.1.4] — 2026-12-25

### Added

- **Raw files open in PhotoCraft with `open_photo`.** They are developed at 16 bits first by the raw developer that is
  installed, as in GIMP. `bit_depth` 8 opens a smaller one. The file is in a folder PhotoCraft may read.
- **More settings work in PhotoCraft.** Levels for one color, the offset and gamma of exposure, saturation beside
  vibrance, the color weights and tint of black and white, `preserve_luminosity` for color balance, `crop` for a
  platform, `export_photo` with `long_edge_px`, `color_profile`, `ppi` and `tiff_compression`, the `quality` of a
  preview, opening at a `bit_depth`, `opacity` on a baked effect, `bake` for every layer, and
  `modify_selection op=refine_edge` with `decontaminate`.
- **Everyday words for finding things.** "couch", "airplane" or "tv" now find what the object finder calls something
  else. A word it doesn't know, such as "red car", gets an answer that says what to try.

### Changed

- **PhotoCraft edits stay where you put them.** These calls give a different picture than before:
  - An adjustment, a fill layer or a mask made from the selection leaves it selected, so the next edit keeps to it too.
  - `add_adjustment` with a `layer` changes that layer alone. Leave `layer` out to change everything below.
    On a clipped layer, the result names the other layers that change with it.
  - `retouch` puts every repair of a layer on one copy of it, so the second repair no longer hides the first.
  - Clarity keeps to the selection, or refuses when live effects the layer already has stand in the way.
  - `layer_mask op=create` replaces the mask a layer has, where it refused before.
  - `add_effect type=vignette` reads `midpoint` the way the other editors do, and `type=add_noise` is gray unless
    `monochrome` is false.
- **Settings that none of the editors in use can do are left out of the tool list.** With Editmamei pinned to GIMP, for
  example, an app is no longer offered `convert_mode bit_depth`.
- **A mindset's plan can skip the check-in (Pro).** Tell your AI app not to ask first, and it can start right away.
  - `plan_edit` takes `go_ahead`. Without it, the plan checks in with you first, as before.

### Fixed

- **Photoshop on Windows no longer fills up while a text layer is selected.** Every step left a few hidden controls behind,
  and after some hundreds of steps every preview and export failed until Photoshop was started again. Now ordinary edits,
  previews and exports leave none. A few still remain after designs and videos (Pro), and after steps on a text layer
  with a mask when Photoshop's rulers are not set to pixels.
  - If Photoshop does run low, for any reason, the next result says so while everything still works, and an error in a
    full Photoshop says to start it again.
- **Saved diagnostics, if you turned them on, are sent when usage statistics are off.** The two settings are independent,
  but the next start deleted saved diagnostics whenever usage was off. With diagnostics off, they are deleted unsent, as
  before.
- **Errors from Photoshop say more.** When a preview fails with Photoshop's generic error, the message names the step
  that failed, and the document's color mode and bit depth. In the usage statistics and the session log, Photoshop that
  can't be reached or is busy, and a document that isn't open, are no longer counted as "other".

## [Editmamei Desktop 0.12.0] — 2026-12-23

### Added

- **Editmamei AI in the Desktop chat, with your Editmamei account.** Sign in and the chat is ready: Inkling and Claude
  Haiku, with no key to paste. Your own API key and Ollama work as before, and a model you already chose stays chosen.
  - A new Account page shows the credits left, what used them, and your next free ones.
  - If you had already signed in to Editmamei Connect in the app, sign in once more, or remove the old sign-in on
    the Account page.
- **Editmamei Desktop looks for updates when it opens.** It shows what is new and installs only when you say so.
  - After updating from an earlier version, the app asks first. On a new install it is on. The switch is in Settings,
    under General.

### Changed

- **Cloud photos in Editmamei Desktop.** The Editmamei Connect screen has a new name, and works as before.

## [2.1.3] — 2026-12-23

### Added

- **A mask image as a selection in PhotoCraft.** A grayscale PNG, such as one made in another program, becomes a saved
  selection: white is selected, black is not, and gray is partly selected.
  - `saved_selection` takes `op=import` with `file_path` and `name`, and `layer` to fit the mask to one layer instead
    of the whole photo. The PNG has 8 or 16 bits per channel, and is in a folder PhotoCraft may read.

### Changed

- **An offer to save when an edit is done.** Your AI app is now told to offer a save at the end, and never to save
  unasked.

### Fixed

- **Groups go inside groups in Photoshop.** Grouping a group left an empty group behind and reported success, and
  moving a group into another one failed.
  - Applies to `layer` with `op=group`, and with `op=reorder` and `position: inside`. A name that doesn't exist, or a
    group moved into itself, is refused before anything changes.
  - `op=group` now takes every layer in the list or none. With the Background layer in it, the call is refused and the
    photo stays as it was, where the other layers were grouped without it before.
- **Joined emoji and Persian text stay whole in Photoshop on Windows.** A family emoji came out as separate people, and
  Persian words lost the character that joins their parts.
- **Accented names are found however they were typed.** An accent can be stored as part of the letter or as a separate
  mark. The two look the same, but a name stored one way could not be found by the other.
  - Applies to layers, groups and saved selections in Photoshop, GIMP and PhotoCraft, and to paths in Photoshop and
    PhotoCraft.
- **Bold, light and italic text in variable fonts in PhotoCraft.** PhotoCraft lists a variable font as one style for
  each slant, so a name like "Montserrat Bold" was refused.
  - `text` takes every named weight such a font reaches, Thin to Black, and `inspect what=fonts` with a `filter` lists
    them. Where fixed fonts of the same family and slant are installed too, only the styles PhotoCraft lists are taken.
- **Cut-outs and logos with a clear margin placed at the wrong size in PhotoCraft.** The size went to the part of the
  picture that shows, so the picture came out too large and off its place.
  - `place_image` with `width_px`, `height_px` or `scale_percent` now sizes the whole picture, see-through edges
    included.

## [2.1.2] — 2026-12-21

### Added

- **Text that shrinks to fit its box in PhotoCraft.** Give a box and ask for a fit, and the text takes the largest
  size at which every word shows.
  - `text` takes `fit` and `min_size_px`. Words stay whole where a smaller size can keep them so, and the result says
    when none can.
- **Transparent, 16-bit and lossless exports in PhotoCraft.** Each is made from a copy where the file needs what the
  photo isn't, so the open photo stays as it is.
  - `export_photo` takes `transparent` (PNG and WebP), `bit_depth` (PNG, TIFF and PSD) and `lossless` (WebP).
  - The result reports what the written file holds, and warns when a setting could not be met.
- **A close look at one part of a photo in PhotoCraft.** A preview can show a region instead of the whole image.
  - `preview` takes `region`.
- **Round fades and exact placement in PhotoCraft.** A layer mask can fade out from a point, and the image can sit at
  an exact spot on a larger canvas.
  - `layer_mask op=gradient` takes `center` and `radius_px`; `canvas_size` takes `offset`.
- **One PhotoCraft per conversation, for programs built on Editmamei.** A program that serves several conversations
  from one process can give each its own.
  - [docs/photocraft.md](docs/photocraft.md) says how.

### Changed

- **Transparent areas go onto white in PhotoCraft exports.** PNG, WebP and TIFF files kept them before, whatever was
  asked.
  - Pass `transparent: true` to `export_photo` to keep them in a PNG or WebP.
- **New text in PhotoCraft is 48 px when no size is given.** It was 12 points.

### Fixed

- **Accented and non-Latin text arrives intact in Photoshop on macOS.** Text such as "Café" no longer turns into
  "Caf√©" in the layer and its name.
  - Applies to `text`, to some layer, group and checkpoint names, and to text inside the strings of an
    `execute_script` script.
- **Large photos work in PhotoCraft.** Previews and finding objects no longer fail on photos of about 48 megapixels.
  - Applies to `preview`, `find_objects` and `selection_preview`.
- **Long saves finish in PhotoCraft.** Without a window open, one step may take up to 10 minutes instead of one.
  - When PhotoCraft doesn't answer in time, the result says it may still be working, and `history op=undo` says the
    edit went unanswered instead of that there was none.
- **Centered text stays put when its box changes in PhotoCraft.** Setting a box on text that already had one moved the
  words.
- **Positions read off a preview land in the right place.** Every preview says how its pixels map to the photo's, in
  Photoshop, GIMP and PhotoCraft.
- **PhotoCraft exports stay in the output folder.** A path that leaves it through a link is refused, and a failed
  flattened export leaves the old file alone.

## [2.1.1] — 2026-12-18

### Changed

- **PhotoCraft needs no setup.** When PhotoCraft is installed, Editmamei finds it at startup and uses it: in the
  PhotoCraft window when PhotoCraft allows AI agents, and headless otherwise.
  - It looks in PhotoCraft's install folders on Windows and macOS, on your PATH, and for a PhotoCraft AppImage in
    `~/Applications`, `~/AppImages` or `~/.local/bin` on Linux.
  - By default PhotoCraft opens photos from your home folder and writes exports only to `Pictures/Editmamei` there. In
    the window, exports go to the folder PhotoCraft grants its AI agents.
  - The settings are now overrides. `EDITMAMEI_PHOTOCRAFT=off` turns PhotoCraft off. The rest are in
    [docs/photocraft.md](docs/photocraft.md).
  - Editmamei refuses a PhotoCraft file path that isn't on this computer, such as a network share, and exports over an
    existing file only when asked to.

### Added

- **Seam fixtures for programs built on Editmamei.** The npm package ships `fixtures/seam/`: the tool list with each
  tool's operations and fields, the error codes, and the module ABI range, as data to test against.

### Fixed

- **Text edits on a hidden layer finish.** In Photoshop, changing a hidden text layer no longer changes the words and
  then fails with "The command Transform is not currently available".
  - Applies to `text` `op=set` with no `layer` named. The layer ends hidden, where it was.
- **Moving, resizing and opacity work on a hidden layer.** Photoshop refuses these on a hidden layer, so Editmamei
  shows the layer for the edit and hides it again after.
  - Applies to every `transform_layer` operation and to `layer` `op=set`.
- **Rolling back a long edit works.** A step list that stops on an error and rolls back now restores the document even
  when its history list is full, as it is after a long edit.
  - Applies to `run_steps` with `on_error: rollback` in Photoshop.
- **A step list that carries on past errors reports what happened.** With `on_error: continue`, a list whose steps all
  ran no longer reports itself as failed, and each failed step names its own kind of error.
  - Applies to `run_steps`. A list still fails when it couldn't run every step.

## [2.1.0] — 2026-12-15

### Added

- **PhotoCraft joins Photoshop and GIMP.** The same tools now edit in PhotoCraft, in its window or headless. Setup is in
  [docs/photocraft.md](docs/photocraft.md).
  - PhotoCraft documents have ids like `pc:1`, and exports write JPEG, PNG, WebP, TIFF and PSD.
  - `generative_remove` and `replace_sky` stay in Photoshop. [docs/photocraft.md](docs/photocraft.md) lists the other
    differences.
- **Brush strokes and healing in PhotoCraft.** The new `paint` tool paints one stroke along points with a brush, pencil,
  eraser, dodge, burn, sponge, blur, sharpen or smudge tool, and `retouch` gains `heal`, `clone` and `spot_heal`.
  - Both run in PhotoCraft only.
- **Mindsets, sets, batches, warps and scripts in PhotoCraft (Pro).** `plan_edit`, `edit_set`, `batch`, `warp_layer` and
  `execute_script` work in PhotoCraft too.

### Changed

- **One `batch` recipe for every editor (Pro).** `batch` takes the same steps in Photoshop, GIMP and PhotoCraft: crop to
  an aspect, resize, convert mode, flip and rotate.
  - Output is JPEG by default. Photoshop also writes PNG on request.
- **A mindset's plan names the moves your editor runs (Pro).** The plan speaks in tool calls, and leaves out a move the
  editor can't make here, offering what it can instead, such as spot healing where no remover runs.

### Fixed

- **Paths land where you point at any resolution.** On a Photoshop document above 72 ppi, `path` points no longer land
  too far out (about 4x at 300 ppi).
- **Moving a layer to the bottom works with a Background.** In Photoshop, the layer stops just above the Background
  instead of failing with "Internal error".
- **A clearer refusal for a baked Color Lookup on a Smart Object.** Photoshop refuses it before adding a layer it
  couldn't merge, and the refusal and the Camera Raw read error say what to do instead.
- **Mindset notes follow every edit again (Pro).** In Photoshop and GIMP, each edit returns the mindset's notes and its
  critic's corrections, and `history op=undo` takes the critic's layers back with the edit.
- **Batch JPEG saves work on Photoshop 2027 (Pro).** The save action is found in the installed Photoshop, whatever its
  year, instead of in a fixed 2026 folder.

## [2.0.2] — 2026-12-14

### Fixed

- **Long step lists finish.** `run_steps` no longer stops after 30 seconds, and later steps no longer time out the
  moment they start.
  - Each step keeps its own time limit, as `ps_sequence` did before 2.0. A list stops starting new steps after five
    minutes and says how many ran.
- **A failed call says what went wrong.** A failed result now starts with its error, so `run_steps` shows the failed
  step's real cause instead of the note naming the editor that handled it.
- **A missing group creates nothing.** `shape`, `fill`, `layer op=copy_selection` and `layer op=group` check the named
  group before making anything, so retrying after the error no longer leaves an extra layer behind.
- **A result names its document once.** When the editor's bare id says the same as `document`, the result no longer
  returns both, and closing a document reports `closed: true` in every editor.
- **Status keeps each editor's session state.** An editor's entry in `status` carries its `session_state` (cold, warm or
  restarted) when the editor reports one.
- **A hidden layer stays hidden in Photoshop.** A tool that names a hidden layer shows it for the edit and hides it
  again after. Closes [#290](https://github.com/editmamei/editmamei/issues/290).
- **Brush strokes leave your brush as they found it.** After a stroke in Photoshop, the brush tool's own size,
  hardness, opacity and flow are put back.
- **A 1.x and a 2.x engine on one computer keep separate downloads.** Each engine line keeps its downloaded module in
  its own folder, so running both side by side no longer makes them replace each other's copy.

### Changed

- **Baking a Color Lookup goes through an adjustment layer.** In Photoshop, the destructive bake loads the lookup into
  an adjustment layer and merges it down. `.look` files are refused for a bake.
- **Usage statistics say more about failures.** A call made inside another tool records which tool it ran in, a refused
  call records the field names it refused (never their values), failures are classed by their cause, and the start of a
  run reports how the previous run ended. [docs/privacy.md](docs/privacy.md) lists every field.

## [2.0.1] — 2026-12-13

### Added

- **Crop for where the photo is going.** `crop` takes a `platform` and crops to that place's shape, then scales down to
  its size, in Photoshop and GIMP.
  - Instagram square and portrait, Story / Reel, YouTube thumbnail, Pinterest pin, link preview, X post and cinema
    widescreen. `keep` holds boxes in the frame, and a Story / Reel result says which rows stay clear of the app's bars.

### Changed

- **Every tool says what it does to your work.** Each tool tells your AI app whether it only reads or can change your
  work, so the app can ask before the right ones.

## [2.0.0] — 2026-12-11

### Changed

- **One set of tools for every editor.** Each capability is now one tool that works in Photoshop and GIMP alike; the
  engine picks the editor from the document. The tool list your AI app loads is less than half its old size.
  - The `ps_` and `gimp_` tool names are removed. [docs/old-tool-names.md](docs/old-tool-names.md) maps each
    one to its new tool, and `tool_guide query=<old name>` finds it.
  - Document ids carry their editor, like `ps:1234` or `gimp:3`.
  - `npx -y editmamei migrate --scan <folder>` lists the old names in your own scripts and skills. `run_steps` and
    saved looks still accept them.
- **Tools come in families.** `status` lists the tools as Help, Photos, Editing, Design, Video and sound, Mindsets and
  looks, and Automation, and `tool_guide` explains any tool it lists.
- **The server is called Editmamei Engine** in the README and its listings. The npm package name is unchanged.

### Added

- **Develop raw files with the developer you have.** `develop op=open_raw` uses Camera Raw in Photoshop, and otherwise
  darktable or RawTherapee, following an `.xmp` or `.pp3` sidecar beside the photo. The result names the developer it
  used and the others it found.
- **Remove an object by name.** `retouch op=fill` takes an `object` and fills it from its surroundings, in Photoshop.
  `retouch op=generative_remove` uses Photoshop's Generative Remove and asks before every use.
- **Text on an object, distort onto a selection.** In Photoshop, `text` can fit text onto a found object, and
  `transform_layer op=distort from_selection=true` takes its corners from the selection.
- **More of GIMP.** `fill` and `match_layer` work in GIMP, and `inspect` reads a GIMP text layer's text, font, size,
  color and alignment, as it does in Photoshop. New GIMP layers blend in the same color space as Photoshop's.
- **Graphics, video and sound render with the engine (Pro).** The render helper behind `make_graphic`, `make_video`
  and `make_sound` now installs with the engine on every platform. `npx -y editmamei status` lists anything it still
  needs, such as the WebView2 runtime on Windows, or WebKitGTK and the GStreamer plugins for MP4 on Linux.

### Security

- **Updated dependencies.** protobufjs 7.6.6, and serde_json 1.0.157 in Editmamei Desktop and the render helper.

## [1.13.2] — 2026-12-06

### Fixed

- **GIMP exports never leave a half-written file.** An export is written next to its destination and moved into place
  only once it is complete, so a failed export leaves the file you already had untouched.
  - `gimp_export`. A full disk is reported as a full disk.
- **A filter on a layer it can't change leaves no copy behind.** A filter on an adjustment layer or a group is refused
  before anything is copied, instead of after.
  - `ps_filter`.
- **GIMP closes when Editmamei does, on Linux.** A GIMP that Editmamei started ends with it instead of running on in the
  background, from Flathub or a regular install.
- **A damaged settings file can be reset.** `editmamei config reset` replaces a settings file that can't be read,
  keeps the old one as a backup, and leaves usage statistics and feature details off.
- **Older Macs get the engine.** On macOS before 13.5, `install` sets up the engine instead of offering Editmamei
  Desktop, which needs 13.5; `--desktop` stops before downloading anything.

## [1.13.1] — 2026-12-05

### Fixed

- **Install leaves Editmamei Desktop's setup alone.** On a computer with Editmamei Desktop, `npx editmamei install`
  run without a terminal (by an AI app or a script) no longer points your AI apps back at the engine. It says Desktop
  manages the setup; `--engine-only` still registers the engine.
- **Safer Desktop install on Linux.** The package is installed from a copy only root can change, checked again against
  the verified download, so no other program running as you can swap it before `sudo` installs it.

## [1.13.0] — 2026-12-05

### Added

- **Editmamei Desktop (beta).** In a terminal, `npx editmamei install` now offers the Editmamei
  Desktop app, and picks it by default on a computer without Editmamei. The app sets the engine up
  for your AI apps, keeps itself up to date and has a chat of its own with the AI provider you choose.
  - Windows (x64), macOS, Debian/Ubuntu and Fedora/RHEL Linux. The download is checked against the
    app's signing key before anything runs. If the default install fails, the engine is set up
    instead.
  - A computer that already has Editmamei keeps the engine unless you choose the app. Without a
    terminal (an AI app or a script running the command), the engine is set up as before.
  - `--engine-only` skips the question. `--desktop` installs the app and stops with an error if it
    can't; from a script, add `--yes`.
- **Point your AI at a folder.** It can list what is in one folder on this computer (names, kinds,
  sizes and dates, never file contents), so you can name a folder of logos, photos or fonts instead
  of each file.
  - New tool: `list_folder`.
- **Offline mode.** `editmamei config set offline true` keeps usage statistics, diagnostics and the
  update check off until you turn it off again.
- **Export a PDF for print.** `ps_export` and `gimp_export` write a one-page PDF, and both take a
  `ppi` that sets the print size without resampling.

### Changed

- **Photoshop on Windows no longer needs VBScript.** Editmamei reaches Photoshop through its own
  core program, since Windows is phasing VBScript out.
  - `ps_ping` says when that program is blocked or missing, instead of reporting Photoshop as
    unresponsive.
  - Text outside ASCII comes back intact in results.

## [1.12.0] — 2026-12-01

### Added

- **Mindsets (Pro).** Ask for something open, like "make it better," and your AI edits the way a
  particular kind of photographer would, in Photoshop or GIMP. It tells you which mindset it chose
  and what it plans to change before it starts.
  - Twelve built-in mindsets, among them the Family Photographer, the Darkroom Printer and the
    Retoucher.
  - `ps_plan_edit` finds a mindset, plans the edit and reviews the result.
  - `ps_edit_photo_set` edits 2 to 20 photos as one set, fitting the rest to a hero photo.
  - `ps_my_mindset` makes and keeps your own mindsets as `.mindset` files in
    `~/.editmamei/mindsets`, through a panel in AI apps that show one.
  - `gimp_plan_edit`, `gimp_edit_photo_set` and `gimp_my_mindset` do the same in GIMP.
- **Look up installed fonts before setting one.** `ps_inspect` with `what: "fonts"` lists the
  installed font families, or the styles and PostScript names that match a filter.
- **Preview part of a photo at full size.** `ps_get_preview` takes a `region` and renders it at
  up to 100%.

### Changed

- **Camera Raw and raw-file develop are now free.** `ps_apply_camera_raw` and `ps_develop_raw`
  move to Community. Developing many raw files at once, as a folder batch, stays in Pro.
  - Two presets with the same name can be told apart as `Group/Name`, and the refusal no
    longer lists file paths.

### Removed

- **The template tools are gone.** Mindsets replace them. Saved template files in `~/.editmamei/`
  are left in place.
  - `ps_template_create_evidence`, `ps_template_save`, `ps_template_list`, `ps_template_apply`,
    `ps_template_verify`, `ps_template_recall` and `ps_template_delete`.

### Fixed

- **Deleting a layer by name deletes that layer.** A name sent as `layer_name` or `layerName` was
  dropped and the active layer was deleted instead; any other key is now refused before anything
  is deleted.
- **Changing a layer by name works when it isn't the active layer.** `ps_set_layer` takes
  `layer_name` and leaves a hidden layer hidden.
- **Histograms of layered documents read the whole picture.** `ps_get_histogram` measures the
  composite from a merged copy.
- **Previews match the export.** The preview copy is flattened before it is resized, so a Clarity
  or Dehaze layer no longer shows a ghost that the export doesn't have.
- **Select Sky says when this install can't run it.** `ps_select_sky` explains a missing sky model
  instead of failing without a reason.
- **GIMP exports with `color_profile: srgb` embed the sRGB profile.**

## [1.11.6] — 2026-11-30

### Changed

- **Closing a Photoshop document with save no longer writes over your original by accident.** A
  save on close is refused when the file it would replace was not written in this session and the
  document has unsaved changes, unless the user asked to replace the original.
  - `ps_close_document` takes `overwrite: true` for that case; the refusal names the other ways
    out (save a copy or export first, or close without saving).

### Fixed

- **Color Range adds to, subtracts from and intersects the selection, and the Magic Wand and Color Range work with
  an adjustment layer selected.** Both sample the nearest visible pixel layer instead, and a
  failed or empty run keeps the selection you had.
  - `ps_select` reports an empty selection as empty.
- **Photo Filter presets apply their own color.** Every preset used to apply the default warming
  color; each one now sends its color, and a call without a color uses Warming (85).
- **GIMP exports, flattens and exact histograms of photos without masked edits are back to their
  earlier speed.** 1.11.5's one-at-a-time render now runs only when a filter is masked, where it is
  faster; otherwise GIMP renders the photo itself, as before 1.11.5.
  - Five unmasked adjustments on a 12 MP photo render in 2.4 s instead of 3.2 s on one CPU core.
  - Region previews still render one filter at a time.
- **A `settings.json` that starts with a byte-order mark loads normally.** Some Windows editors and
  PowerShell 5 add one when saving as UTF-8.

### Security

- **A damaged `settings.json` keeps your off switches off.** If the file can't be read, usage
  data, previews sent to the AI, scripts and Actions, Adobe generative credits and the update check
  all stay off until it is fixed, and the file is left as it is.
  - A value that isn't `true` or `false` (such as `"false"` in quotes) reads as off.
- **Tighter checks on files and programs Editmamei runs.**
  - Client programs for `editmamei install` are found only through `PATH`, never the current
    folder.
  - Temporary working copies are the only documents closed during cleanup.
  - GIMP paths refuse Windows stream and device names.
  - License and module requests no longer follow redirects.

## [1.11.5] — 2026-11-26

### Changed

- **Faster GIMP exports, flattens and region previews of photos with many masked edits.** Live
  filters now render one at a time, a masked one only around its mask, instead of GIMP rendering
  the whole stack at once.
  - A 10.8 MP photo with five masked noise reductions and three other masked filters exported in
    51 s instead of 143 s on one CPU core.
  - A region preview renders only the region and what its filters reach: 22 s instead of 37 s for
    2000×1400 px of that photo.
  - The result matches GIMP's own render, apart from noise reduction's tile seams and the outermost
    pixels along the canvas edge.

### Fixed

- **A reopened `.xcf` exports as it looked before it was saved.** GIMP brings softly masked live
  filters back from an `.xcf` slightly changed; exports now read each filter's mask from its
  channel, which comes back unchanged.

## [1.11.4] — 2026-11-25

### Changed

- **Faster GIMP previews after selections, and faster reopening of saved photos.** Building a
  preview no longer renders every live edit at full size first, and a new selection no longer
  throws away the preview it can reuse.
  - On a 24 MP photo with eight live filters, building the preview copy went from 9.4 s to 2.3 s.
  - A reopened `.xcf` with live filters builds its preview copy the same faster way.

### Added

- **GIMP exports report their clipped pixels.** A flat export (JPEG, PNG, WebP, TIFF) returns how
  many pixels are pure black and pure white, counted the way an exact histogram counts them, so a
  clipping check needs no second full-size render.
  - `gimp_export` returns `clipping` with `pixels`, `low` and `high`.

## [1.11.3] — 2026-11-25

### Added

- **Browser-style blending for GIMP layers.** A GIMP layer or group can blend in perceptual space,
  so partly transparent pixels, soft edges and text look the way they do in Photoshop and browsers.
  - `gimp_layer` set takes `blend_space`: `auto`, `linear` or `perceptual`. GIMP's default is
    linear, and changing a layer's mode resets it to `auto`.
  - `gimp_inspect` reports each layer's blend and composite space.
- **Delete a saved selection in GIMP.** `gimp_modify_selection` takes `op: delete`. A selection a
  filter still uses as its mask is kept until that filter is removed.

### Fixed

- **Vignettes look the same on portrait photos.** In GIMP, a vignette on a photo taller than wide
  was much stronger than the same vignette on a landscape one. Fixes #230.
  - The radius follows the layer when it is cropped, rotated, resized or transformed.

## [1.11.2] — 2026-11-23

### Fixed

- **A clear message when Windows blocks the core program.** When Windows refused to start
  Editmamei's core program, every call failed with only "spawn UNKNOWN". The error now names the
  program and what to check. Fixes #216.
  - `ps_ping` includes the explanation when Photoshop is otherwise reachable.
- **Sequences say why they stopped.** When a step in a sequence fails, the error now ends with that
  step's own error instead of a generic message.
  - A `ps_sequence` run that runs out of time names the step that didn't run.
- **License and setting values are checked.** A value that isn't shaped like a license key is
  refused locally and never sent, and license requests have time limits, so a server that never
  answers no longer holds startup.
  - Activating a new key from the extension setting continues in the background.
  - Telemetry and update-check address overrides must use https, and `EDITMAMEI_GIMP_PATH` must be
    an absolute local path.
  - Setting `ps_path` now says it has no effect.
- **Diagnostics follow your current choice.** Diagnostics queued in an earlier session are dropped
  at startup if you have since turned diagnostics off.
  - Folder names that contain an apostrophe are removed from diagnostic messages, leaving only the
    file name.
- **Safer module updates.** A malformed download response is refused before anything is saved, and
  a damaged install record no longer lets an older module version replace a newer one.

## [1.11.1] — 2026-11-19

### Fixed

- **Photoshop on Windows in every language.** On Windows set to Japanese, Chinese, Korean or
  another language whose code page couldn't read the scripts, every Photoshop call failed with
  "Cannot convert". Fixes #214.
  - Non-English text written into a script, such as in `ps_execute_script` code, no longer arrives
    garbled on any Windows.
- **Windows accounts with non-English names.** When the account name in the temp folder path had
  characters outside English letters, every Photoshop call failed with "File or folder does not
  exist". Fixes #215.

## [1.11.0] — 2026-11-17

### Added

- **Install for the ChatGPT desktop app and Codex.** `npx -y editmamei install` now adds Editmamei
  to the ChatGPT desktop app and Codex as well, and `status` and `uninstall` cover them.
  - It edits only Editmamei's own entry in their `config.toml` and leaves the rest of the file
    alone. In the ChatGPT desktop app, Editmamei's tools are in Work mode.
- **One-editor packages.** `npx -y @editmamei/photoshop-mcp` or `npx -y @editmamei/gimp-mcp` starts
  Editmamei with only that editor's tools.
  - Each one runs the same release as `editmamei`.
- **The Editmamei skill in one command.** `npx skills add editmamei/editmamei` adds the skill, which
  teaches the assess, plan, edit and check workflow, to AI apps that load skills.
- **One-click install for Cursor and VS Code.** The README has an install button for each, and the
  app asks before it adds Editmamei.
- **Clarity in GIMP.** Your assistant can add clarity to a photo in GIMP: more local contrast,
  weighted toward the midtones, without clipping or darkening the photo.
  - `gimp_add_adjustment` type `clarity`.
- **Merge Down in Photoshop.** Your assistant can merge a layer into the one below it.
  - `ps_merge` `mode: "down"`. It refuses where Ctrl+E would do a different merge: several layers
    selected, a clipping-group base, or a hidden layer.

### Changed

- **Linux sessions list only the GIMP tools.** Photoshop has no Linux version, so its tools no
  longer load there, which keeps the tool list your AI app reads much shorter.
  - Setting the editor to `photoshop` still loads them.
- **Feature details names more Photoshop operations.** 23 more operations a script can run, such
  as Shadows/Highlights, Color Range and Exposure, are counted by name instead of as `unknown`.
  - The full list is in [docs/feature-names.md](docs/feature-names.md).

### Fixed

- **The right Photoshop on Windows when two versions are installed.** Editmamei drives the version
  it detected (the newest, or the one `PHOTOSHOP_PATH` names), not whichever was installed last.
- **GIMP calls survive a brief Windows file lock.** A request that hit a file held open by another
  program, such as antivirus, failed. It now retries. Fixes #200.
- **Rectangle and ellipse selections can start off the canvas.** `ps_select` accepts a negative
  left or top, and Photoshop clips the selection to the canvas.
- **GIMP export names a missing folder.** `gimp_export` and `gimp_save_xcf` say the output folder
  doesn't exist before GIMP is asked to write there.
- **Opening a damaged file in GIMP gives a clear error.** `gimp_open_document` reported an internal
  Python error for a file GIMP couldn't decode.
- **Photoshop tools on a computer without Photoshop say so.** They failed with a missing-file
  error instead.

## [1.10.2] — 2026-11-11

### Added

- **Clarity and Dehaze, and Grain adjustment layers.** Your assistant can add Photoshop's Clarity
  and Dehaze layer and its Grain layer, non-destructive like the other adjustment layers.
  - `ps_add_adjustment_layer` types `clarity_dehaze` and `grain`. They need Photoshop 2026 (27.3)
    or later.

### Fixed

- **The Relight preview finds the photo on plain backdrops.** It failed on photos with a flat gray
  or white studio backdrop or a pale sky, saying it couldn't find the photo in Photoshop's window.
- **Clarity and Dehaze, and Grain layers are named correctly.** Inspecting a document reported them
  as normal pixel layers.

## [1.10.1] — 2026-11-11

### Added

- **Relight a photo with Photoshop's Relight.** Ask for Relight and your assistant adds up to three
  lights, placed with the Relight panel's own sliders, as a new layer above the original.
  - `ps_relight` needs Photoshop 2027 (28.0) or later, signed in to Adobe and online.
  - Each render spends Adobe Firefly generative credits from your Adobe account (30 per render in
    Photoshop 28.0). Editmamei asks you before every render, in your AI client's own prompt. A
    client that can't show the prompt asks you in the chat first.
  - Your assistant uses it only when you ask for Relight, or say yes after it's offered.
  - **A free preview first.** Your assistant can open Photoshop's Relight panel with its lights,
    show you Photoshop's own low-resolution preview, and close the panel without rendering. No
    credits are used. Windows with Photoshop in English, for now.
  - Relighting a Relight layer re-renders it in place instead of stacking a new layer. It costs the
    same as the first render.
  - Color temperatures use Photoshop's nine Relight presets, 1000K to 10000K.
- **A switch for tools that spend Adobe credits.** Turn it off and those tools aren't offered at
  all.
  - `editmamei config set automation.allow_adobe_generative_credits false`, or **Allow Adobe
    generative AI tools** in Claude Desktop. On by default. See
    [settings](docs/mcp-reference.md#settings).

### Fixed

- **A slow GIMP operation no longer costs you your work.** A call that runs past its time limit
  stops waiting instead of stopping GIMP, so the operation finishes and your layers stay.
  - The call returns `gimp_still_working`. The next call waits for the earlier one, then reports
    how it ended. GIMP is restarted only if it gives no answer for 15 minutes.
  - `gimp_ping` reports a busy GIMP as connected and busy.

### Changed

- **Usage stats name more AI apps.** The app that connected is now one of 32 named apps, among them
  Codex, Gemini CLI, ChatGPT, Cline and Zed, instead of 5. It's still a fixed list, never the raw
  name. See [privacy](docs/privacy.md).
- **The npm and registry descriptions name GIMP.**

## [1.9.7] — 2026-11-09

### Added

- **Feature details: which editing features are used.** Daily counts of the fixed option values a
  tool declares, such as which filter or blend mode was asked for, and of script operations from a
  [published list](docs/feature-names.md). No install ID, and never a path, a layer name, text or a
  script.
  - On by default for a new install. An install from before this setting is asked once, in its AI
    client, and stays off until it says yes.
  - `editmamei config set telemetry.features false`, or **Share feature names** in Claude Desktop.
    Turning off usage stats stops it too. See [privacy](docs/privacy.md).
- **Delete several GIMP filters in one call.** `gimp_filter` op=delete takes `filter_ids`, up to 100. If any id is unknown, nothing is deleted.

### Fixed

- **GIMP exports keep the photo's colors.** A Display P3 photo no longer comes out dull: exports
  embed the image's own color profile by default, and can convert to sRGB or Adobe RGB instead.
  - `gimp_export` takes `color_profile` (`keep`, `srgb`, `adobe-rgb`). Previews are sRGB, and
    open, inspect and export report the color space.
- **Claude Desktop toggles no longer undo a choice made elsewhere.** A setting changed with
  `editmamei config` or in the settings file stays put unless you move the toggle. An off toggle
  still wins for that launch.

### Changed

- **Speaks MCP 2026-07-28.** Editmamei moves to the MCP SDK v2 and answers both the 2025 protocol
  and 2026-07-28 over stdio. 2025 clients work exactly as before.
- **A finer default grain.** `gimp_add_effect` add_noise defaults to 0.02 (was 0.2, a heavy grain
  on a photo). An existing filter keeps its own amount.
- **Clearer vignette guidance.** The description says which radius and gamma settings reach black
  before the corner and show a hard edge.
- **The registry listing has the Editmamei icon.**

## [1.9.6] — 2026-11-04

### Fixed

- **Tools get enough time to finish.** Every Photoshop tool now has its own time limit of at least
  30 seconds, so ordinary work on a busy machine isn't cut off early.
  - `ps_execute_script` and `ps_play_action` get 120 seconds, and each Pro tool now gets its own
    limit, up to 300 seconds for `ps_batch`.
- **After a timeout, the next call waits for Photoshop.** A timeout stops the wait, not Photoshop.
  The next script now waits up to 30 seconds for Photoshop to answer, and fails without running if
  it doesn't, so two scripts don't run on top of each other.
- **Starting your AI client no longer opens Photoshop.** The check at startup only talks to
  Photoshop if it is already running. Tool calls still start it when needed.
- **A device removed from your license gets a clear message (Pro).** Pro locks on that device with
  its own reason and the steps to fix it, instead of appearing active while updates fail.
  - Activating no longer risks taking a second device slot if a step fails partway through.
- **Guidance reaches AI apps that read only a tool's structured result.** This covers guidance that
  used to appear only in the text, including the message to start Photoshop from `ps_ping`.

### Security

- **Script, Action and preset files are refused by where a path really points.** A link or a
  different spelling of the path no longer gets past the check.
  - `ps_batch` uses the same check, and refuses a folder given as an input image.
- **Windows system tools run without a shell.**

### Changed

- **Usage stats gain three counts.** Documents processed per `ps_batch` or `ps_sequence` call, result
  size per session, and how many calls used a template, batch, sequence or Action. Counts only, never
  content. [`docs/privacy.md`](docs/privacy.md) lists every field.
- **The README is shorter, and the technical reference moved into `docs/`.**

## [1.9.5] — 2026-11-03

### Fixed

- **AI object masks line up on images of any size.** Images are scaled to the size the model expects
  before encoding, so masks no longer drift on images whose long side isn't 1024 px.
- **Tools refuse a call that leaves out a required argument, and name it.** The check now runs before
  any tool starts.
  - `ps_inspect`, `ps_guides` and `ps_transform_canvas` also name their missing argument correctly.
- **Tool descriptions say what the tools do.** Your AI no longer gets wrong directions from them.
  - `exp_gamma` on `ps_add_adjustment_layer` had its direction reversed: above 1 brightens midtones,
    below 1 darkens them.
  - `bw_tint_hue` accepts its own default of 220.
  - `ps_detect` and `ps_read_scene` now say that `annotate:true` returns a JPEG to your AI client.
- **Warnings reach AI apps that read only a tool's structured result.** Warnings and next steps from
  the GIMP preview, histogram, compare and transform tools now appear there, along with the notice
  when an image is withheld.
- **GIMP opens a file already at the requested precision, and vignettes stay in place in region
  renders.**

### Security

- **Script, Action and preset files are refused where an image is expected.** This covers opening and
  placing images, and map and sky files.
- **Windows system tools start from System32.** `cscript`, `tasklist`, `reg`, `taskkill` and `where`
  no longer resolve through the search path.
- **The privacy doc says that diagnostic error text can name a layer or repeat a value.**

## [1.9.3] — 2026-10-25

### Fixed

- **Text in GIMP can change size without naming a font.** Asking for a new size alone keeps the
  layer's current font instead of being refused.
  - `gimp_text` with `op: "set_font"` accepts `font_size` on its own. With neither a font nor a
    size, it says so.

### Security

- **Every install gets exactly the dependencies the release was tested with.** The npm package now
  carries its own dependency tree, so installing it fetches nothing else from the registry.
  - Applies to `npx editmamei`, global installs, and the Claude plugin. The download is larger,
    about 35 MB.
  - Release builds check every dependency's registry signature before packaging it.

## [1.9.2] — 2026-10-24

### Changed

- **Listed in the MCP Registry as `io.github.editmamei/editmamei-photoshop-mcp`.** The
  registry's search matches server names only, so the new name makes Editmamei show up when
  people search for Photoshop. The npm package name and existing setups are unchanged.

### Security

- **Dependencies updated for published advisories.** Picks up fixed releases of zod, body-parser,
  hono, fast-uri and ip-address, which address denial-of-service and URL-parsing issues.

## [1.9.1] — 2026-10-21

### Fixed

- **Sky replacement finds Photoshop's own skies by name.** `ps_replace_sky` no longer needs a file
  path: name a built-in sky, ask for the list, or leave it out to get Blue Sky 001.
  - `sky` takes a sky's name, such as "Blue Sky 002" or "Sunset Sky 003". Skies you saved in
    Photoshop work too. `sky: "list"` returns the installed skies without changing the image.
  - `sky_file` is now optional and still takes any image on disk.
- **A missing font comes back with names you can use.** When `ps_text` can't find a font, it
  suggests installed fonts that match parts of the name you asked for, at most three styles per
  family.

## [1.9.0] — 2026-10-18

### Added

- **GIMP exports layered PSD files.** `gimp_export` writes a `.psd` that keeps layers, masks,
  opacity, blend modes and groups, for finishing in Photoshop.
  - Live filters are baked into each layer, a group with its own filter is merged into one layer,
    and text is written as pixels.
  - Photoshop blends partly transparent layers and blend modes in gamma space, so those can look
    slightly different there; the export result lists them.
- **Refine a saved GIMP selection.** `gimp_modify_selection` moves into the Community set: expand,
  contract, feather, border, invert, harden or smooth a selection saved with `gimp_select`.
- **Outlines, glows and edge-preserving blur in GIMP.** `gimp_add_effect` adds `outline`,
  `outer_glow` and `surface_blur`, and the layer tools add the `grain_extract` and `grain_merge`
  blend modes.
  - Outline width and glow spread go up to 50 px, which keeps a large photo's export time
    reasonable.
- **GIMP text can wrap inside a box and size itself to fit.** `gimp_text` takes a `box` that wraps
  the text, a `set_box` op for an existing layer, and `fit`, which picks the largest size that
  fits the box. Text without a box behaves as before.

### Changed

- **Editmamei says when it cannot find Photoshop at all.** When no Photoshop install is detected,
  `ps_ping` says so and explains how to point Editmamei at one with `PHOTOSHOP_PATH`, instead of
  asking you to open Photoshop.
- **GIMP files saved with the new effects need 1.9.0 to keep their settings.** An earlier version
  opening such a file reads those filters back from GIMP instead of from Editmamei's saved record.
  Files without the new effects are unaffected.

### Fixed

- **A slow Photoshop save is no longer reported as a failure when it finished.** A `ps_save_psd`
  that runs past its time limit is checked on disk, and saving has a time budget of its own.
- **GIMP vibrance matches Photoshop's strength.** The same `vibrance` value now gives a similar
  result in both editors.
- **GIMP results list what they found.** Listed filters, region statistics, checkpoints and layers
  now appear in the result text, not only in the structured result.
- **An out-of-range image or layer id is answered as not found.** A GIMP id too large for GIMP to
  hold no longer fails with an internal overflow error.
- **A module download refused for your region is reported once.** It is no longer retried.

## [1.8.0] — 2026-10-06

### Added

- **GIMP gains selections, layer masks, text and layer transforms.** Five more `gimp_*` tools move
  from development into the Community set.
  - `gimp_select` builds a selection from a shape, a color range, a magic-wand region, a layer's
    opaque pixels or a gradient, and saves it under a name.
  - `gimp_layer_mask` adds, removes, applies or inverts a layer mask from a saved selection, and
    `gimp_get_selection_preview` shows what is selected.
  - `gimp_text` creates and restyles live text layers.
  - `gimp_transform_layer` fits, scales, moves, rotates, flips, skews or free-transforms one layer.
- **You can turn off tools that run script code.** Set `automation.allow_execute_script` to
  `false` with `editmamei config set` or in settings.json, and those tools refuse. Only you can
  change it; no tool can.
- **Hosts can lower GIMP's image size limit.** The `EM_GIMP_MAX_MEGAPIXELS` environment variable
  lowers the largest document the GIMP engine will create or grow to. It can never raise it.

### Changed

- **Layer masks and moving layers have new homes in GIMP.** `gimp_create_mask` is replaced by
  `gimp_select` plus `gimp_layer_mask`, and `gimp_layer` no longer has a move operation: use
  `gimp_transform_layer` with `op: "move"`.
- **Photoshop file paths must be on a local drive, and saves no longer overwrite unasked.** File
  paths follow the same rule as the GIMP tools, and saving over a file you didn't create in this
  session needs `overwrite: true`.
  - `ps_open_document`, `ps_place_image`, `ps_replace_sky` and the filter file paths refuse
    network shares, device paths and drive-less Windows paths. A leading `~/` means your home
    folder.
  - `ps_save_psd` and `ps_export` require the format's extension (`.psd`, `.jpg`, `.png`); JPEG
    export no longer accepts `.jpeg`.

### Fixed

- **Phone photos open upright in GIMP.** JPEGs that store their rotation in EXIF, as most phone
  portraits do, are now rotated on open and place, and the rotation tag is cleared so nothing
  rotates them twice.
- **GIMP's open-document list shows only your documents.** Internal preview copies no longer
  appear in it or count toward the open-document limit.
- **Shrinking a GIMP selection no longer eats into the canvas edge.** A selection touching the edge
  of the image keeps its hold on that edge when it is contracted.
- **Usage data no longer carries folder names that contain spaces.** The path cleaner now reduces
  paths like `C:\Projects\Acme Corp\x.psd` to the file name, as it already did for paths without
  spaces.

### Security

- **Dependency updates close five advisories**, including an IP-spoofing issue in `proxy-addr`
  (critical) and a denial-of-service issue in `source-map-js`.
  - The MCP SDK moves to 1.32.1 for an advisory about its OAuth client sending credentials to an
    authorization server the MCP server chooses (GHSA-6qxp-vccf-f47h).

## [1.7.1] — 2026-10-02

### Added

- **Editmamei is available as a Claude plugin.** A plugin bundle for Claude's plugin directory
  carries the Editmamei skill and a launcher pinned to this release.
  - Plugin installs get their own update notice, which tells you to update the plugin rather than
    rerun npx.
- **Setup notes for more AI clients.** `docs/clients.md` covers configuration for MCP clients
  beyond Claude Desktop, Claude Code and Cursor, with each one's known limits.

### Fixed

- **Running Editmamei in several AI clients at once no longer double-counts usage data.** Each
  server process now keeps its own session state and only recovers sessions from processes that
  have exited.
  - Startup drains and outbox compaction claim the outbox by rename, so concurrent processes
    neither send the same events twice nor drop each other's.
- **The skill upload instructions point at the right claude.ai screen.** `editmamei install` and
  `editmamei --help` now say Settings > Skills, then Add > Upload skill.

### Changed

- **Corrected docs.** Tool counts (83 for Photoshop, 24 for GIMP), the Pro feature list (raw
  develop, batch, object-aimed edits), the free trial terms, and the privacy page's description
  of license checks and Pro module updates now match the product.

## [1.7.0] — 2026-09-29

### Added

- **GIMP can now work with layers, build composites and go back to a saved state.** Eight new
  `gimp_*` tools take the GIMP beta from single-photo grading to multi-layer editing.
  - `gimp_layer` creates, deletes, duplicates, groups, reorders, moves, renames and restyles layers
    (opacity, blend mode, visibility), merges one down or flattens the image; `gimp_bake` merges a
    layer's live filters into its pixels.
  - `gimp_create_document` starts a blank canvas, `gimp_place_image` places another photo into the
    document as a new layer, `gimp_canvas` extends the canvas for borders and frames, and
    `gimp_convert_image_mode` switches between colour and grayscale.
  - `gimp_add_effect` adds live vignette, black and white, motion blur, lens blur, noise and drop
    shadow effects, re-editable like the adjustments. The vignette is subtle by default; a smaller
    `radius` makes it stronger.
  - `gimp_checkpoint` saves the image's state to disk and restores it later, the undo the beta was
    missing.

### Fixed

- **GIMP adjustments now land on the layer you point to.** Naming a layer by its id was ignored,
  so the adjustment went onto whichever layer happened to be selected.
  - `gimp_add_adjustment` now honours `layer_id`.
  - A setting that belongs to a different adjustment type (for example `saturation` on the
    `saturation` type, whose setting is `scale`) is now refused with the type's own settings,
    instead of adding a filter that does nothing.
- **Turning off image previews now covers Photoshop too.** The `privacy.send_previews_to_llm`
  setting only applied to GIMP, so Photoshop previews still reached the model.
  - It now applies to every tool, including an image inside a `ps_sequence` result.

## [1.6.0] — 2026-09-26

### Added

- **GIMP support, in beta.** Editmamei can now edit photos in GIMP 3.2, which runs in the
  background with nothing installed into it. You follow the work through previews in chat, and the
  saved `.xcf` keeps every adjustment as a live filter you can change in GIMP afterwards.
  - Sixteen `gimp_*` tools cover opening and closing images, thirteen non-destructive adjustments
    (curves, levels, exposure, brightness and contrast, hue and saturation, colour balance, colour
    temperature, shadows and highlights, saturation, vibrance, sharpen, noise reduction and
    Gaussian blur), masks for those adjustments, crop, resize, rotate and flip, `.xcf` saving,
    export to JPEG, PNG, WebP and TIFF with metadata removed, and previews, histograms and
    before/after comparisons.
  - The tools appear when GIMP is found in its standard install location, or when you point
    Editmamei at it with the `gimp_path` setting or `EDITMAMEI_GIMP_PATH`. On Linux, the Flathub
    Flatpak is found too. The Photoshop tools are unchanged.
  - Set `editor` to `gimp` (or `EDITMAMEI_EDITOR=gimp`) to use GIMP even when Photoshop is
    installed.
  - Not in the beta yet: healing and cloning, subject or sky selection, text, new layers, and
    undo. Crop, resize, rotate and flip can't be undone in the session, so save the `.xcf` first.
  - Pro features are Photoshop-only. See the [GIMP guide](docs/gimp.md).

## [1.5.1] — 2026-09-22

### Added

- **A troubleshooting guide.** Step-by-step fixes for Pro not unlocking, Photoshop not responding,
  checking whether an update actually applied, and running two installs on one machine.
  - The install guide now separates the three ways Editmamei updates: an `npx` config (nothing to
    do), a global npm install (update it yourself), and the Claude Desktop extension (replace the
    bundle).

### Changed

- **Usage telemetry now records what it had to discard.** Session summaries include counts of
  events dropped before they could be sent, so missing usage data can be told apart from less
  usage. The new fields are listed on the privacy page.
  - A startup that resends queued telemetry no longer sends again what it already delivered.

### Fixed

- **Pro no longer locks when your AI client restarts it often.** A client that restarted
  Editmamei many times in a short spell could stop the license from checking in, so Pro locked
  even though the license was fine.
  - A license check that hits a busy moment is retried, and a failed one now waits before trying
    again instead of retrying on every start.
  - The Pro module update check runs at most once a day rather than on every start.

- **You are told why Pro isn't working, and what to do about it.** When Pro is locked or its
  checks aren't getting through, your assistant now gets the reason and the fix once per session,
  instead of the Pro tools quietly disappearing.
  - `ps_ping` carries the note, worded for the actual cause: a client restarting too fast, an
    ended or expired subscription, a failed module update, or a system clock that was once set
    ahead.
  - Pro tools stay listed while a license isn't unlocking. Calling one explains what is wrong,
    rather than your assistant reporting that the tool doesn't exist.

## [1.5.0] — 2026-09-18

### Added

- **Develop a raw file before it opens (Pro).** Camera Raw's own settings file is written beside
  the raw and the file is then opened, which reaches the panels a filter never can: Upright
  levelling and perspective, crop with straighten, and lens profile correction.
  - `ps_develop_raw`, with `read`, `adjust` (merge into the existing develop) and `apply`
    (replace) modes. The previous settings file is backed up first; masks and Looks made in
    Camera Raw are carried through untouched.
  - Applies your own saved Camera Raw presets by name.
  - Out-of-range values are refused with the limit named, because Camera Raw discards them
    silently rather than clamping.
  - HEIC is refused: Photoshop opens HEIC by a route that never reads the settings file, so the
    develop would be written and ignored.
  - A raw that is already open is refused unless you ask to reopen it. Opening rasterises the
    pixels, so a develop written afterwards cannot reach that document.

- **Open a raw file at 16 bit.** `ps_open_document` takes `bit_depth` (8 or 16) for raw sources.
  It has to be decided at open, because converting afterwards flattens the document. When the
  request could not be honoured the result says so in `bit_depth_warning`.

### Changed

- **Telemetry now describes the session, and the privacy page says exactly what is sent.**
  - New per-session counters: duration, retries, edits, kept work, whether the session ended
    after a failure, dropped events, and the outcome of a Pro module update. A
    `client_connected` event records which MCP client connected and what it negotiated.
  - Result size in bytes is recorded on usage rows. The result itself never is.
  - Photoshop's locale and the document's bit depth and colour mode are included in opt-in
    diagnostics.
  - `npx` runs, global installs, and project-local installs are now distinguished, since each
    updates differently, and the update notice says the right thing for each. An install whose
    entry path cannot be read reports `unknown` rather than guessing.
  - The privacy page gains a legal section: who the controller is, the lawful basis for each
    tier, retention, and how to exercise access, erasure and objection. The install ID is
    described as pseudonymous rather than anonymous: it is random and derived from nothing about
    you, but it is stable. The country, time zone, and serving datacenter the network edge
    derives from the connection are now listed among what is recorded with it. A test pins the
    first-run disclosure text to the page so the two cannot drift.

## [1.4.0] — 2026-09-07

### Added

- **Run a whole series of edits in one request.** Several tool calls you already know you want can
  now be sent together and run in order against the current document, instead of one round trip
  each.
  - `ps_sequence` moves out of development into the shipped surface.
  - Best for dependent steps you do not need to look at in between — select, adjust, then merge.
    If the next step depends on inspecting this one, keep calling the tools individually.
  - On a failure it can stop, carry on, or undo the whole series back to where it started. The undo
    is checked against the document afterwards rather than assumed, and it reports plainly when it
    could not restore — for instance when Photoshop's history buffer has already discarded the
    state it was aiming for.
  - When you ask for undo-on-failure, steps that fall outside what an undo can reach are refused
    before anything runs: writing a file, creating, opening or closing documents, switching the
    active document, and moving the history cursor directly.
  - A series runs at most 25 steps, cannot contain another series, and stops starting new steps
    after five minutes. Each step keeps its own time limit exactly as it would on its own.

- **Select the in-focus part of an image.** Photoshop's Focus Area selects by depth-of-field
  sharpness, which is the fastest way to separate a subject from a blurred background.
  - Available as `ps_select` with `mode: "focus_area"`. It was never a shipped tool before, so
    nothing you were using has moved.

### Changed

- **Results no longer carry a preview image unless you ask for one.** The annotated picture was
  most of what a result weighed, and it was being returned whether or not anyone looked at it.
  - `ps_detect` and `ps_read_scene` now take `annotate: true` when you want the marked-up image.
    The measurements they return are unchanged.
  - Inside a series of calls, an inline preview is kept only for the last step.

- **The AI selection tools now say what they actually selected.** Instead of reporting only that a
  selection was made, they return its measured extent, so the next decision is based on the
  document rather than an assumption.
  - `ps_select_subject`, `ps_select_sky`, and `ps_select` with `mode: "focus_area"`.

- **Each tool now has its own time limit, replacing the flat thirty seconds.** The limits come from
  how long each tool really takes, so a legitimately slow operation is no longer cut off — but most
  tools are now held to less than thirty seconds, not more.
  - Six tools were raised, the largest being scene reading and channel work, which could previously
    fail on a big document even when Photoshop had finished.
  - Around half were lowered, so a fast tool now reports a genuine hang sooner. If an operation
    that used to succeed starts timing out on your machine, raise every limit at once by setting
    `EDITMAMEI_SCRIPT_TIMEOUT_MS` — see the install guide.
  - Where a tool asks for a specific amount of time for a particular step, that request is honoured
    exactly, above or below its own limit.

- **A horizon that cannot be established is now reported as absent, not estimated.** Scene reads
  used to return a guessed horizon line; they now say when the image does not support one.
  - The horizon in a scene read carries whether it was detected, and a reason when it was not, so
    code that reads its position should check that first.
  - `ps_select_by_reference` targets that lean on the horizon — `above_horizon` among them — now
    report honest absence instead of scoring against a guess.

- **macOS 13 or later is now required.** The Mac binaries are built with a newer toolchain that
  will not load on macOS 12.
  - Photoshop 2026 itself requires macOS 13, so no supported Photoshop install is affected.
  - Windows requirements are unchanged.

### Fixed

- **Brightness readings from the histogram were wrong on saturated images.** Clipping,
  percentile, median and spread readings were computed from a mixture of the colour channels rather
  than from actual pixel brightness, and were furthest off exactly where colour is strongest.
  - Affects `ps_get_histogram` with `channel: "luminosity"` or `"composite"`. Those readings
    are now taken from the per-pixel brightness Photoshop itself reports.
  - The average was correct before and stays correct, but on an RGB document it moves slightly:
    the weighting is 0.30/0.59/0.11, so it will not match an average computed as Rec. 709. Lab and
    Grayscale documents read their own lightness channel and are unaffected.

- **Bug reports now identify what kind of failure occurred.** Every failure recorded in your local
  session log is classified — no document open, layer not found, Photoshop busy, timed out —
  instead of some being left unlabelled.
  - This is what a diagnostic bundle carries, so a report distinguishes a genuine defect from a
    call that simply asked for something that was not there. The error text a tool returns to your
    assistant is unchanged.

- **A session's summary is filed under the day the work happened.** Work spanning midnight, or a
  session that ended unexpectedly, is no longer attributed to the wrong day.

## [1.3.0] — 2026-08-29

### Added

- **Replace a sky without leaving the conversation.** Photoshop's own sky replacement is now part
  of Community, driven from a preset sky or an image file of your own.
  - `ps_replace_sky` moves out of development into the shipped surface.
  - It relies on Photoshop's AI processing, like the existing subject and sky selections. If it
    reports that parameters are not valid, switch the processing option in
    Preferences → Image Processing and restart Photoshop.
  - Photoshop's sky model can stop being available part-way through a long session; restarting
    Photoshop brings it back.

- **See which documents are open, and choose the one you mean.** You can now list every open
  document and switch the active one by name or id, without touching any pixels.
  - `ps_document` moves out of development into the shipped surface.
  - It answers even when no document is open, which makes it the way back after a call fails
    because nothing was open.
  - When two open documents share a name, switching by that name is refused rather than guessed
    at — target those by id instead.

### Fixed

- **A Pro module built for a newer version of the app no longer replaces the one that works.** The
  module's compatibility marker is now checked before anything is downloaded or installed.
  - Previously such a module was installed anyway, loaded none of its tools, and still reported
    success — while the module that had been working was already deleted to make room for it.
  - An entry whose marker is missing, or is not a number at all, could also leave the app
    downloading the whole module again at every start without ever being able to use it. Both are
    now refused before anything on disk changes.

- **Repairing no longer reports a failure when the only thing needed is an app update.** If the
  published module requires a newer Editmamei than the one installed, that is now stated plainly
  and the command succeeds.
  - It previously printed an error and exited with a failure code for a state where nothing was
    broken and the installed module was untouched, which made routine support checks look like
    faults.
  - While the installed module still works, that situation is no longer logged as a warning on
    every start either.

### Changed

- **Tool descriptions no longer point at tools your edition does not include.** Some descriptions
  in Community referred to capabilities that are not part of it, which could send the assistant
  looking for tools that were never there.

## [1.2.1] — 2026-08-25

### Fixed

- **A Pro module newer than the app no longer costs you Pro entirely.** A module built after your
  installed version could register a tool the app did not recognise, and the app responded by
  rolling back the whole module at every start.
  - Unrecognised tools are now skipped one at a time with a warning and the rest of the module
    loads. The all-or-nothing rollback remains for a module at or below the app's version, where
    re-downloading it genuinely does fix the problem.
  - Re-downloading could never cure the newer-module case, because the installed module already
    matched what the server offered — so the app stayed in Community every start until it was
    updated by hand.
  - This protects future versions from the same class of problem. If you are already affected,
    installing this release is what clears it.

- **Reading the scene no longer runs out of time on a large document.** `ps_read_scene` worked out
  every selectable region before it answered, which on a big layered file consumed most of the
  thirty seconds Photoshop allows a script and often failed outright.
  - Measured on a 4898×3265 layered document: about thirty seconds before, around five after. A
    Photoshop session that has already done a lot of channel work can be slower than that.
  - On that document three of the seven regions it derived up front resolved to nothing, so a
    large part of the wait bought nothing at all.

### Changed

- **The scene read now offers regions and works each one out when you ask for it.** It reports what
  it can select rather than selecting everything in advance; the first request for a region pays
  for that region, and repeats are immediate.
  - Because nothing has been measured yet, an offered region carries no confidence score and is
    marked `candidate`. It is a candidate, not a promise — `ps_select_by_reference` still scores it
    and can still report honest absence.
  - **`save_regions` now defaults to `false`; it was `true`.** Pass `save_regions: true` to
    `ps_read_scene` for the previous behaviour, where every region is derived and scored in one
    call. If you have a saved prompt or a wrapper that relied on `region_menu` arriving already
    scored, this is the setting to add.
  - A region worked out this way is remembered for the rest of the session, so asking for it again
    is instant. Pass `refresh: true` if you have changed the image in a way that changes what the
    region means. A narrowed request — one passing `label`, `instance` or `composition_context` —
    is never cached, because the stored region cannot record which subject or which priors it was
    derived for; those re-derive every time.
  - A scene read now also clears the derived `scene:*` channels when the document has changed, so a
    stale mask is not handed back after a scene read. The `scene:` channel-name prefix is reserved
    for exactly this reason: a channel of your own named `scene:something` will be deleted along
    with them.

### Added

- **A document can be closed by name or id, not only whichever one is in front.** `ps_close_document`
  takes an optional `name` or `id`, so closing one file out of several no longer means bringing it
  to the front first.
  - If two open documents share a name, the call fails and says so rather than guessing. Photoshop
    permits duplicate names, and picking one silently would send later edits to the wrong file.

- **Release notes can be read and subscribed to, linked from the command line and the update
  notice.** `editmamei --help` lists them beside Docs and Issues, and the notice shown when an
  update is available points at them too.

## [1.2.0] — 2026-08-23

### Added

- **`ps_batch` runs an edit over a folder of images as one Photoshop batch (Pro).** A recipe is
  turned into a Photoshop Action and handed to Photoshop once, so a set of images costs one
  round trip rather than one per file.
  - Ops are `run`, `preview`, and `export_action`. `preview` reports what would be processed
    without touching anything.
  - Files a percent-based crop would ruin are skipped rather than silently mangled, and the run
    reports which ones and why.
  - Large sets are processed in chunks.

### Changed

- **`ps_ping` stops waiting on a Photoshop that isn't there.** The liveness question could
  previously wait out the full script budget — about thirty seconds — and even start Photoshop as
  a side effect. When a detected install has no running process, the ping now skips the script
  round trip and says so, with no launch attempt; only the first ping of a session still spends up
  to a few seconds on the startup version check it reports. A Photoshop that is running but still
  starting up keeps the full budget, since a cold start legitimately takes longer than any short
  cutoff would allow.

### Removed

- **The eight tool names superseded by `ps_filter`, `ps_group`, and `ps_text` in 1.1.0 are gone.**
  Call the op-discriminated tool instead:
  - `ps_apply_filter` → `ps_filter`
  - `ps_create_group` → `ps_group(op=create)`
  - `ps_move_layer_to_group` → `ps_group(op=add_layer)`
  - `ps_set_group_blend_mode` → `ps_group(op=set_blend_mode)`
  - `ps_ungroup` → `ps_group(op=ungroup)`
  - `ps_delete_group` → `ps_group(op=delete)`
  - `ps_create_text_layer` → `ps_text(op=create)`
  - `ps_set_text` → `ps_text(op=set_font / set_color / set_alignment / set_content)`

### Fixed

- **The update notice now reaches the session that should see it.** The startup version check
  raced the first `ps_ping` of a session and usually lost, so the one ping most sessions make
  never carried the notice. The first ping now waits for the check (bounded at four seconds),
  asks for the notice to be relayed (`notify_user` in the result), and — when the previous
  session's failures are among the fixes the newer version ships — names them, so the reason to
  update is the one you already felt. The check is still a single request to the public npm
  registry, and reading the previous session's log never leaves this machine.

- **Layer names containing non-ASCII characters now survive the round trip on Windows.** A layer
  Photoshop named itself in a non-English UI — `Farbfüllung 1`, `Kopie` — came back with the
  accented characters replaced by `?`, so naming that layer in the next call could not match it.
  Names are now escaped at both script boundaries and arrive intact.

- **`ps_delete_layer` no longer deletes a group.** When the given name matched a group rather than
  a layer, the group and everything inside it was removed and the call reported success. It now
  declines and says the name is a group; use `ps_group(op=delete)` to delete one deliberately.

- **`ps_group(op=add_layer)` now prefers a layer over a same-named group** when resolving
  `layer_name`, instead of letting the layer order decide which one moves. A group is still moved
  when nothing else matches the name, so nesting one group inside another works as before.

- **A layer-not-found error now spells the missing name the way you would send it back.**
  Non-ASCII characters in the "Have:" list were shown as escape sequences, which could not be used
  verbatim in the retry.

## [1.1.0] — 2026-08-14

### Added

- **Filters applied to a Smart Object can now be changed after the fact.** A Smart Filter can be
  listed, hidden, re-blended and removed without rasterizing the layer or starting the edit again.
  - `ps_filter` gains `op: list | set_visibility | set_blend | remove` alongside the default
    `op: apply`, and `as_smart_filter` applies a filter to a Smart Object non-destructively.
  - `ps_inspect` gains `what=smart_object` for reading a layer's Smart Object state.
  - Removing a filter renumbers the ones above it, so re-read the list before the next call that
    takes an index.

- **A clipped layer can be unclipped.** Releasing a clipping mask now ships; previously a layer
  could be clipped with no way to reverse it except the Photoshop menu or an undo.
  - `ps_clipping_mask` takes `op: create | release`. Both do nothing rather than fail when the
    layer is already in the requested state.
  - Releasing a layer in the middle of a clipping chain also releases the layers above it, which
    is Photoshop's own behaviour.

- **A failed layer lookup names the layers that exist.** Asking for a layer by a name that is not
  in the document now answers with the available names instead of only reporting the miss.

### Changed

- **Editmamei now requires Node 22 or newer.** Node 20 reached end of life on 2026-04-30, so it is
  no longer a supported runtime; installing on Node 20 will fail the engine check.
  - Dependency major versions are pinned, so routine updates stay on minor and patch releases.

- **Filters, layer groups and text each work through one tool instead of several.** Related
  operations sit behind a single name with an `op` argument, so there is one obvious tool per
  subject rather than several with similar names.
  - `ps_filter`, `ps_group` and `ps_text` are the names to use. The previous names still work for
    this release and will be removed in the next one.
  - `grow` and `similar` move to `ps_modify_selection`, which is where the rest of the
    change-an-existing-selection modes live; both are still accepted on `ps_select` for this
    release.

- **Editing a raw-sourced photo starts with a develop pass.** Opening a raw file now steers the
  first tonal step through Camera Raw rather than a layer adjustment, which is where raw files
  hold their latitude.

### Fixed

- **Error messages more often say what actually went wrong.** Failures raised by the scripting
  engine are matched against the wording Photoshop really emits, so more of them arrive as a
  specific cause instead of a generic failure.

- **Startup and connection checks no longer report a success they did not confirm.** The
  Photoshop version and reachability probes report only what they verified, and concurrent probes
  share one round trip instead of racing.

## [1.0.3] — 2026-08-08

### Fixed

- **Editmamei can now be listed in the official MCP registry.** The published
  package was missing the `mcpName` field, which the registry reads to confirm
  that an npm package and a registry entry belong to the same project.
  - The build assembles the published `package.json` from an explicit list of
    fields. `mcpName` was not on that list, so it was dropped from every
    release up to 1.0.2 even though the repository declared it.
  - Published npm versions cannot be changed, so the field appears for the
    first time in this release.

## [1.0.2] — 2026-08-08

### Fixed

- **Editmamei now starts on a machine where Photoshop cannot be installed.** It
  completes the handshake and answers a tool listing, then fails each tool call
  with a message naming the reason, instead of failing at startup.
  - The Photoshop connection is built on first use rather than at boot, so an
    unreachable Photoshop is reported per call rather than preventing the server
    from running at all.
  - This is what lets an MCP directory enumerate the tool surface in a Linux
    sandbox, where Photoshop does not exist.

### Changed

- **The engineering notes cited in the source comments are published.** The
  ActionManager descriptor conventions, the ExtendScript wrapper contract, and
  the tool design rules now live under
  [`docs/engineering/`](docs/engineering/), so those references resolve.

## [1.0.1] — 2026-08-08

### Fixed

- **The npm package and the one-click bundle now include the license text.** The
  1.0.0 artifacts shipped without a license file: the build staged a file named
  `LICENSE` while this repository's file is `LICENSE.md`, and the copy step
  skipped missing files silently. The staging now picks the right license file
  per edition, fails the build if a required document is absent, and tests pin
  the packaged contents so this cannot regress quietly.

### Changed

- **The user documentation moved into this repository.** Installation, getting
  started, the FAQ, the privacy notes, the Pro feature list, and the roadmap now
  live under [`docs/`](docs/), updated for the fair-source split. The old wiki
  is archived and keeps the release notes for versions before 1.0.0.
- Bug reports and feature requests now point at
  [this repository's issue tracker](https://github.com/editmamei/editmamei/issues)
  everywhere the product mentions it: `package.json`, the diagnostics bundle,
  and the CLI help text.
- The macOS test job now gates merges instead of reporting informationally.

## [1.0.0] — 2026-08-07

**The first release published from this repository, and the first released as
fair source.** Editmamei itself is not new — it has been shipping to users since
early 2026 — but its Community Edition source is public from this release
onward, under the Functional Source License with an MIT future.

`1.0.0` marks that change, not a rewrite. If you are already running Editmamei,
this is an ordinary upgrade: the tool surface, the schemas, and the behaviour
are the ones you already have.

### Added

- The Community Edition source, published: the MCP server, the tool surface, the
  Go snippet engine that generates the ExtendScript Photoshop runs, and the
  offline test suite that verifies what would be sent without opening Photoshop.
- A Contributor License Agreement and the check that enforces it. It is a licence
  grant, not an assignment — contributors keep the copyright in their work. It
  exists so the promise that every release converts to MIT after two years can
  cover the whole work.

### Fixed

- **A leftover directory could stop a verified module from loading.** When an
  installed module was regenerated, the superseded copy was deleted as part of
  the load rather than as housekeeping, so a single unreadable directory inside
  it turned a successful regeneration into a failed verification.
  - Affected macOS and Linux only; permissions do not block a directory read the
    same way on Windows.
  - The removal is now best-effort and logs instead of throwing. The path that
    restores the previous tree, which is genuinely load-critical, is unchanged.

### Internal

- The Community edition gate derives the names it must reject from a committed
  list when the commercial dispatch table is not present, so it can run in this
  repository rather than failing on a file that only exists privately.
- A guard asserts this tree contains no commercial or private paths: no
  restricted directory, no `-pro` suffixed file, no Go file carrying an
  unnegated `pro` build constraint, and no private build script.

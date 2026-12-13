# Local voice runtime changes

These files update an existing Windows Voice Studio installation. The editor uses OMNIVOICE_HOME or the hooloi surgalt folder in Downloads.

* Copy voice_studio.py and the editor files electron/pronunciation.py, electron/mn_english.py, electron/mn_numbers.py, electron/mn_phrases.py to the installation’s scripts directory. Place the electron/cmudict directory alongside them, including its license.
* The Windows patch targets the OmniVoice checkout at e3c7218c3b4ed7271d712a47f88085bda802bada. From that checkout, run git apply --check with the absolute path to omnivoice-windows.patch before applying it with git apply. Skip the patch if the fixes are already present.
* The experimental tone conversion feature uses tone_clone_model.onnx and tone_color_extract_model.onnx under models/tone_onnx from https://huggingface.co/seasonstudio/openvoice_tone_clone_onnx/tree/abb763f5399bed4a70b79f65915259f285b1956b.
* Restart Voice Studio and the editor. Keep the existing Python environment, training scripts, model files, profiles, and pronunciation.json local. They are not bundled with this update.

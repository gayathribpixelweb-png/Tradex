import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import upload_visual_guides_direct_db as uploader


class TestVisualGuideUploaderSelection(unittest.TestCase):
    def test_requested_guides_only_need_their_screenshot_files(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            screenshot_dir = Path(temporary_directory)
            for guide_id in ("register", "login"):
                shutil.copyfile(
                    uploader.SCREENSHOT_DIR / f"{guide_id}.png",
                    screenshot_dir / f"{guide_id}.png",
                )

            with patch.object(uploader, "SCREENSHOT_DIR", screenshot_dir):
                guides = uploader.load_and_validate_manifest({"register", "login"})

        self.assertEqual(
            {guide.metadata["guide_id"] for guide in guides},
            {"register", "login"},
        )
        self.assertEqual(
            {guide.image_path.name for guide in guides},
            {"register.png", "login.png"},
        )


if __name__ == "__main__":
    unittest.main()

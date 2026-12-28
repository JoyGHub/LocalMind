import io
import math
import tempfile
import unittest
import wave
from fractions import Fraction
from pathlib import Path
from unittest import mock

import av
import numpy as np
from PIL import Image

from backend import llm_api
from backend.files import inspector, media, storage
from backend.upscaler import catalog as upscaler_catalog


def _make_wav_bytes(duration_sec: float = 1.0, sample_rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    n_samples = int(duration_sec * sample_rate)
    t = np.arange(n_samples) / sample_rate
    tone = (0.25 * np.sin(2 * math.pi * 440.0 * t) * 32767).astype(np.int16)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(tone.tobytes())
    return buf.getvalue()


def _make_mp4_bytes(tmp_dir: Path, frames: int = 18, fps: int = 6) -> bytes:
    out_path = tmp_dir / "synth.mp4"
    with av.open(str(out_path), mode="w") as container:
        v_stream = container.add_stream("mpeg4", rate=fps)
        v_stream.width = 160
        v_stream.height = 120
        v_stream.pix_fmt = "yuv420p"

        a_stream = container.add_stream("aac", rate=16000)
        a_stream.layout = "mono"

        for i in range(frames):
            # Shift colors mid-video so scene_change detects distinct keyframes
            color = (220, 30, 30) if i < 6 else ((30, 220, 30) if i < 12 else (30, 30, 220))
            img = np.full((120, 160, 3), color, dtype=np.uint8)
            frame = av.VideoFrame.from_ndarray(img, format="rgb24")
            for pkt in v_stream.encode(frame):
                container.mux(pkt)
        for pkt in v_stream.encode():
            container.mux(pkt)

        # Add ~3 seconds of mono audio
        n_samples = int((frames / fps) * 16000)
        chunk_size = 1024
        for start in range(0, n_samples, chunk_size):
            count = min(chunk_size, n_samples - start)
            samples = np.zeros((1, count), dtype=np.float32)
            a_frame = av.AudioFrame.from_ndarray(samples, format="fltp", layout="mono")
            a_frame.sample_rate = 16000
            a_frame.pts = start
            a_frame.time_base = Fraction(1, 16000)
            for pkt in a_stream.encode(a_frame):
                container.mux(pkt)
        for pkt in a_stream.encode():
            container.mux(pkt)

    return out_path.read_bytes()


def _make_animated_gif_bytes() -> bytes:
    imgs = [
        Image.new("RGB", (64, 48), (255, 0, 0)),
        Image.new("RGB", (64, 48), (0, 255, 0)),
        Image.new("RGB", (64, 48), (0, 0, 255)),
        Image.new("RGB", (64, 48), (255, 255, 0)),
    ]
    buf = io.BytesIO()
    imgs[0].save(buf, format="GIF", save_all=True, append_images=imgs[1:], duration=100, loop=0)
    return buf.getvalue()


class MediaToolsTests(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.files_dir = Path(self.tmp_dir.name) / "files"
        self.uploads_dir = Path(self.tmp_dir.name) / "uploads"
        self.files_patcher = mock.patch.object(storage, "FILES_DIR", self.files_dir)
        self.uploads_patcher = mock.patch.object(upscaler_catalog, "UPLOADS_DIR", self.uploads_dir)
        self.files_patcher.start()
        self.uploads_patcher.start()
        self.client = llm_api.app.test_client()

    def tearDown(self):
        self.files_patcher.stop()
        self.uploads_patcher.stop()
        self.tmp_dir.cleanup()

    def test_inspect_audio_and_video_via_pyav(self):
        wav_saved = storage.save_staged_file_bytes(_make_wav_bytes(1.2), "tone.wav")
        wav_insp = inspector.inspect_file({"file_id": wav_saved["fileName"], "original_name": "tone.wav"})
        self.assertEqual(wav_insp["kind"], "audio")
        self.assertTrue(wav_insp["details"]["hasAudio"])
        self.assertFalse(wav_insp["details"]["hasVideo"])
        self.assertAlmostEqual(wav_insp["details"]["durationSeconds"], 1.2, delta=0.1)

        mp4_saved = storage.save_staged_file_bytes(_make_mp4_bytes(Path(self.tmp_dir.name)), "demo.mp4")
        mp4_insp = inspector.inspect_file({"file_id": mp4_saved["fileName"], "original_name": "demo.mp4"})
        self.assertEqual(mp4_insp["kind"], "video")
        self.assertTrue(mp4_insp["details"]["hasVideo"])
        self.assertTrue(mp4_insp["details"]["hasAudio"])
        self.assertEqual(mp4_insp["details"]["videoStreams"][0]["width"], 160)
        self.assertEqual(mp4_insp["details"]["videoStreams"][0]["height"], 120)

    def test_transcribe_media_extracts_audio_and_filters_segments(self):
        mp4_saved = storage.save_staged_file_bytes(_make_mp4_bytes(Path(self.tmp_dir.name)), "talk.mp4")
        fake_whisper = {
            "text": "Hello everyone. Let us review Q4 budget.",
            "model": "small",
            "device": "cpu",
            "language": "en",
            "languageProbability": 0.99,
            "segments": [
                {"start": 0.0, "end": 1.2, "text": "Hello everyone."},
                {"start": 1.2, "end": 2.8, "text": "Let us review Q4 budget."},
            ],
        }
        with mock.patch.object(media, "_call_whisper_service", return_value=fake_whisper) as spy:
            res = media.transcribe_media({
                "file_id": mp4_saved["fileName"],
                "original_name": "talk.mp4",
                "language": "en",
                "search": "budget",
            })
        spy.assert_called_once()
        self.assertEqual(res["source"], "whisper")
        self.assertEqual(res["segmentCount"], 1)
        self.assertIn("budget", res["content"])
        self.assertIn("[00:01.2 - 00:02.8]", res["content"])

    def test_extract_video_frames_interval_timestamps_scene_change_and_gif(self):
        mp4_saved = storage.save_staged_file_bytes(_make_mp4_bytes(Path(self.tmp_dir.name)), "clip.mp4")

        interval_res = media.extract_video_frames({
            "file_id": mp4_saved["fileName"],
            "original_name": "clip.mp4",
            "mode": "interval",
            "max_frames": 3,
            "max_dimension": 320,
        })
        self.assertEqual(interval_res["frameCount"], 3)
        for frame in interval_res["frames"]:
            self.assertTrue((self.uploads_dir / frame["fileName"]).is_file())
            self.assertTrue(frame["imageUrl"].startswith("/api/upscale/uploads/"))

        ts_res = media.extract_video_frames({
            "file_id": mp4_saved["fileName"],
            "timestamps": [0.2, 1.5],
        })
        self.assertEqual(ts_res["mode"], "timestamps")
        self.assertEqual(ts_res["frameCount"], 2)

        scene_res = media.extract_video_frames({
            "file_id": mp4_saved["fileName"],
            "mode": "scene_change",
            "max_frames": 3,
        })
        self.assertGreaterEqual(scene_res["frameCount"], 2)

        import base64
        gif_b64 = base64.b64encode(_make_animated_gif_bytes()).decode("ascii")
        gif_res = media.extract_video_frames({
            "image_base64": f"data:image/gif;base64,{gif_b64}",
            "original_name": "anim.gif",
            "max_frames": 2,
        })
        self.assertEqual(gif_res["frameCount"], 2)

    def test_streaming_upload_and_media_route_origin_guards(self):
        upload_resp = self.client.post(
            "/api/files/upload",
            data={"file": (io.BytesIO(_make_wav_bytes(0.5)), "clip.wav")},
            content_type="multipart/form-data",
            headers={"Origin": "http://localhost:3333"},
        )
        self.assertEqual(upload_resp.status_code, 200)
        self.assertEqual(upload_resp.get_json()["category"], "audio")

        for route in ("/api/tools/transcribe_media", "/api/tools/extract_video_frames"):
            resp = self.client.post(route, json={"file_id": "x.mp4"}, headers={"Origin": "https://evil.example.com"})
            self.assertEqual(resp.status_code, 403)


if __name__ == "__main__":
    unittest.main()

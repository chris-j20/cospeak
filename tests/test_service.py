import io
import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import audio
import server
import store


class ServiceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory()
        cls.original_data = store.DATA
        store.DATA = server.DATA = Path(cls.temporary.name).resolve()
        store.initialize()
        server.seed_voice()
        # No lifespan: these API/storage tests do not load native models.
        cls.client = TestClient(server.app, base_url='http://127.0.0.1:8823')

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        store.DATA = server.DATA = cls.original_data
        cls.temporary.cleanup()

    def session(self):
        response = self.client.post('/api/sessions', json={'title': 'A test session'})
        self.assertEqual(response.status_code, 201)
        return response.json()['id']

    def test_transformation_preserves_original_and_parent(self):
        identity = self.session()
        original = self.client.post(f'/api/sessions/{identity}/text', json={'text': 'The original.'}).json()
        edited = self.client.post(f'/api/sessions/{identity}/text', json={
            'text': 'An edited copy.', 'parent_id': original['id']}).json()
        items = self.client.get(f'/api/sessions/{identity}').json()['artifacts']
        self.assertEqual([i['text'] for i in items], ['The original.', 'An edited copy.'])
        self.assertEqual(edited['parent_id'], original['id'])
        self.assertEqual(items[0]['file_size_bytes'], len(b'The original.'))

    def test_parent_cannot_reference_another_session(self):
        first, second = self.session(), self.session()
        original = self.client.post(f'/api/sessions/{first}/text', json={'text': 'One session.'}).json()
        response = self.client.post(f'/api/sessions/{second}/text', json={
            'text': 'Another session.', 'parent_id': original['id']})
        self.assertEqual(response.status_code, 404)

    def test_cross_origin_writes_and_untrusted_hosts_are_rejected(self):
        response = self.client.post('/api/sessions', json={}, headers={'Origin': 'https://unrelated.example'})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.client.get('/api/sessions', headers={'Host': 'unrelated.example'}).status_code, 400)

    def test_large_json_and_empty_text_are_rejected(self):
        self.assertEqual(self.client.post('/api/sessions', content=b'x' * (1024**2 + 1),
                         headers={'Content-Type': 'application/json'}).status_code, 413)
        identity = self.session()
        self.assertEqual(self.client.post(f'/api/sessions/{identity}/text', json={'text': '   '}).status_code, 422)

    def test_invalid_media_leaves_no_orphaned_audio(self):
        identity = self.session()
        before = set((store.DATA / 'artifacts').iterdir())
        response = self.client.post(f'/api/sessions/{identity}/audio', files={'file': ('bad.mp3', b'not audio')})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(set((store.DATA / 'artifacts').iterdir()), before)

    def test_playlist_cannot_read_an_existing_local_audio_file(self):
        identity = self.session()
        playlist = f"ffconcat version 1.0\nfile '{server.ROOT}/vendor/pocket-tts-raven/voices/example.wav'\n".encode()
        response = self.client.post(f'/api/sessions/{identity}/audio',
                                    files={'file': ('playlist.wav', playlist, 'audio/wav')})
        self.assertEqual(response.status_code, 422)

    def test_removing_a_model_keeps_other_models_and_voice_samples(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            models = root / 'models'
            models.mkdir()
            removed = models / 'fluid-speech-pro'
            removed.mkdir()
            (removed / 'weights.bin').touch()
            marker = models / '.fluid-speech-pro-installed'
            marker.touch()
            mini_marker = models / '.fluid-speech-mini-installed'
            mini_marker.touch()
            data = root / 'data'
            with patch.object(server, 'ROOT', root), patch.object(server, 'DATA', data), patch.object(store, 'DATA', data):
                store.initialize()
                server.seed_voice()
                store.execute('INSERT INTO voices VALUES (?,?,?,?,?,?)',
                              ('saved-test', 'Saved voice', '', 6, 'Test sample', store.now()))
                sample = data / 'voices/saved-test.wav'
                sample.write_bytes(b'test audio')
                source = store.artifact(store.session()['id'], 'audio', 'Test input', duration=6)
                pending = store.create_job(source, kind='transcription', origin='web', model='fluid-speech-pro')
                self.assertEqual(self.client.delete('/api/models/fluid-speech-pro').status_code, 409)
                store.update_job(pending['id'], status='completed')
                response = self.client.delete('/api/models/fluid-speech-pro')
                self.assertEqual(response.status_code, 204, response.text)
                self.assertEqual(self.client.get('/api/status').json()['models']['fluid-speech-pro']['state'], 'missing')
                self.assertEqual(sample.read_bytes(), b'test audio')
                self.assertEqual([voice['id'] for voice in self.client.get('/api/voices').json()], ['saved-test'])
            self.assertFalse(removed.exists())
            self.assertFalse(marker.exists())
            self.assertTrue(mini_marker.exists())

    def test_job_history_uses_initiating_route_and_keeps_the_model(self):
        sample = io.BytesIO()
        with wave.open(sample, 'wb') as file:
            file.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            file.writeframes(bytes(32000))
        files = {'file': ('origin-test.wav', sample.getvalue(), 'audio/wav')}
        pro = 'fluid-speech-pro'
        with patch.object(server.recognizers[pro], 'status', return_value={'state': 'ready', 'error': None}):
            web = self.client.post('/api/studio/transcriptions', files=files, data={'model': pro})
        external = self.client.post('/v1/transcription-jobs', files=files, data={'model': 'fluid-speech-mini'})
        self.assertEqual(web.status_code, 202, web.text)
        self.assertEqual(external.status_code, 202, external.text)
        for response, origin, model in ((web, 'web', pro), (external, 'api', 'fluid-speech-mini')):
            identity = response.json()['id']
            rows = self.client.get('/api/jobs', params={'origin': origin}).json()['jobs']
            job = next(row for row in rows if row['id'] == identity)
            self.assertEqual(job['origin'], origin)
            self.assertEqual(job['model'], model)
            self.assertFalse(job['live'])
            self.assertFalse(any(row['id'] == identity for row in self.client.get(
                '/api/jobs', params={'origin': 'api' if origin == 'web' else 'web'}).json()['jobs']))

    def test_sync_continuation_archive_and_delete_recording(self):
        sample = io.BytesIO()
        with wave.open(sample, 'wb') as file:
            file.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            file.writeframes(bytes(32000))
        files = {'file': ('recording.wav', sample.getvalue())}
        inputs = {'capture_id': '1' * 32, 'model': 'fluid-speech-mini', 'notes': 'First note.', 'title': '  Dictated notes  ',
                  'captured_at': '2026-12-06T23:45:00+13:00', 'clock_timezone': 'Pacific/Auckland',
                  'clock_anchors': json.dumps([{'offset': 0, 'at': '2026-12-06T10:45:00Z'},
                                               {'offset': .5, 'at': '2026-12-06T10:46:10Z'}])}
        uploaded = self.client.post('/api/studio/recordings', data=inputs, files=files)
        self.assertEqual(uploaded.status_code, 202, uploaded.text)
        job = uploaded.json()
        identity = job['id']
        self.assertEqual(job['notes'], 'First note.')
        self.assertEqual(job['custom_title'], 'Dictated notes')
        self.assertEqual(job['source']['metadata']['captured_at'], inputs['captured_at'])
        self.assertEqual(job['source']['metadata']['clock_anchors'], json.loads(inputs['clock_anchors']))
        rows = self.client.get('/api/jobs?origin=web').json()['jobs']
        self.assertTrue(next(row['live'] for row in rows if row['id'] == identity))
        duplicate = self.client.post('/api/studio/recordings', data=inputs, files=files)
        self.assertEqual(duplicate.json()['id'], identity)
        original = job['source']['id']
        store.update_job(identity, status='completed')
        path = f'/api/jobs/{identity}'
        self.assertEqual(self.client.patch(path + '/notes', json={'notes': 'More notes.'}).status_code, 204)
        renamed = self.client.patch(path + '/title', json={'title': '  Planning meeting  '})
        self.assertEqual(renamed.status_code, 200, renamed.text)
        self.assertEqual(renamed.json()['custom_title'], 'Planning meeting')
        rows = self.client.get('/api/jobs?origin=web').json()['jobs']
        self.assertEqual(next(row['custom_title'] for row in rows if row['id'] == identity), 'Planning meeting')
        continued = self.client.post('/api/studio/recordings', files=files, data={
            **inputs, 'capture_id': '2' * 32, 'job_id': identity, 'source_id': original, 'notes_changed': 'false',
            'captured_at': '2026-12-07T23:45:00+13:00', 'clock_timezone': 'UTC',
            'clock_anchors': json.dumps([{'offset': 0, 'at': '2026-12-07T10:45:00Z'}])})
        self.assertEqual(continued.status_code, 202, continued.text)
        job = continued.json()
        self.assertEqual(job['id'], identity)
        self.assertEqual(job['duration'], 2)
        self.assertEqual(job['source']['parent_id'], original)
        self.assertEqual(job['source']['metadata']['continuations'], [1])
        self.assertEqual(job['source']['metadata']['captured_at'], inputs['captured_at'])
        self.assertEqual(job['source']['metadata']['clock_timezone'], 'Pacific/Auckland')
        self.assertEqual(job['source']['metadata']['clock_anchors'],
                         [*json.loads(inputs['clock_anchors']), {'offset': 1, 'at': '2026-12-07T10:45:00Z'}])
        self.assertEqual(job['notes'], 'More notes.')
        self.assertEqual(job['custom_title'], 'Planning meeting')
        self.assertEqual(self.client.patch(path + '/title', json={'title': 'x' * 121}).status_code, 422)
        store.update_job(identity, status='completed')
        cleared = self.client.post('/api/studio/recordings', files=files, data={
            **inputs, 'capture_id': '3' * 32, 'job_id': identity, 'source_id': job['source_id'],
            'notes_changed': 'false', 'title_changed': 'true', 'title': ''})
        self.assertEqual(cleared.status_code, 202, cleared.text)
        self.assertEqual(cleared.json()['custom_title'], '')
        self.assertTrue(self.client.patch('/api/jobs/' + identity, json={'archived': True}).json()['archived'])
        self.assertNotIn(identity, [job['id'] for job in self.client.get('/api/jobs').json()['jobs']])
        self.assertIn(identity, [job['id'] for job in self.client.get('/api/jobs?archived=true').json()['jobs']])
        self.assertFalse(self.client.patch('/api/jobs/' + identity, json={'archived': False}).json()['archived'])
        self.assertEqual(self.client.delete('/api/jobs/' + identity).status_code, 204)
        self.assertEqual(self.client.get('/api/jobs/' + identity).status_code, 404)
        self.assertFalse((store.DATA / 'artifacts' / job['source_id']).exists())
        self.assertFalse((store.DATA / 'artifacts' / original).exists())

    def test_legacy_recording_clock_marks_old_continuations_as_unknown(self):
        source = {'metadata': {'live': True, 'captured_at': '2026-12-07T10:45:00Z', 'continuations': [60]}}
        self.assertEqual(server.recording_clock(source), [
            {'offset': 0, 'at': '2026-12-07T10:45:00Z', 'estimated': True},
            {'offset': 60, 'at': None}])

    def test_notes_on_an_upload_can_be_added_edited_and_removed(self):
        source = store.artifact(self.session(), 'audio', 'Uploaded audio', duration=10)
        job = store.create_job(source, kind='transcription', origin='api', model='fluid-speech-mini')
        path = f"/api/jobs/{job['id']}"
        self.assertEqual(self.client.get(path).json()['notes'], '')
        self.assertEqual(self.client.patch(path + '/title', json={'title': 'Upload'}).status_code, 409)
        self.assertEqual(self.client.patch(path + '/notes', json={'notes': 'Queued notes'}).status_code, 204)
        store.update_job(job['id'], status='completed')
        self.assertEqual(self.client.get(path).json()['notes'], 'Queued notes')
        for text in ('First line\n\n<Second line>', ''):
            self.assertEqual(self.client.patch(path + '/notes', json={'notes': text}).status_code, 204)
            self.assertEqual(self.client.get(path).json()['notes'], text)
        self.assertEqual(self.client.patch(path + '/notes', json={'notes': 'x' * 100001}).status_code, 422)
        self.assertEqual(self.client.patch('/api/jobs/missing/notes', json={'notes': ''}).status_code, 404)

    def test_uploaded_audio_has_metrics_and_jobs_are_durable(self):
        identity = self.session()
        sample = io.BytesIO()
        with wave.open(sample, 'wb') as file:
            file.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            file.writeframes(bytes(32000))
        response = self.client.post(f'/api/sessions/{identity}/audio',
                                    files={'file': ('silence.wav', sample.getvalue(), 'audio/wav')})
        self.assertEqual(response.status_code, 201, response.text)
        item = response.json()
        self.assertEqual(item['duration'], 1)
        self.assertEqual(item['sample_rate'], 16000)
        self.assertGreater(item['file_size_bytes'], 32000)
        job = self.client.post('/api/transcriptions', json={'artifact_id': item['id']}).json()
        duplicate = self.client.post('/api/transcriptions', json={'artifact_id': item['id']}).json()
        self.assertEqual(duplicate['id'], job['id'])
        store.update_job(job['id'], status='running', progress=.5, processed_seconds=.5)
        server.save_checkpoint(job['id'], {'offset': .5, 'tokens': []})
        store.initialize()
        recovered = self.client.get('/api/jobs/' + job['id']).json()
        self.assertEqual(recovered['status'], 'queued')
        self.assertEqual(recovered['progress'], .5)
        self.assertTrue(server.checkpoint_path(job['id']).exists())
        self.assertEqual(self.client.post('/api/jobs/' + job['id'] + '/cancel').json()['status'], 'cancelled')
        self.assertEqual(self.client.post('/api/jobs/' + job['id'] + '/retry').json()['status'], 'queued')

    def test_voice_requires_consent_and_valid_sample(self):
        response = self.client.post('/api/voices', json={'artifact_id': 'missing', 'name': 'A voice', 'consent': False})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.client.delete('/api/voices/alba').status_code, 409)

    def test_session_totals_and_deletion_keep_other_sessions_and_saved_voices(self):
        identity, other = self.session(), self.session()
        empty = next(item for item in self.client.get('/api/sessions').json() if item['id'] == identity)
        self.assertEqual((empty['audio_duration_seconds'], empty['text_word_count']), (0, 0))
        original = store.artifact(identity, 'text', 'Original', text='One two\nthree')
        store.artifact(identity, 'text', 'Edited', text='Four\t五', parent_id=original['id'])
        sample = io.BytesIO()
        with wave.open(sample, 'wb') as file:
            file.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            file.writeframes(bytes(4 * 32000))
        item = self.client.post(f'/api/sessions/{identity}/audio',
                                files={'file': ('silence.wav', sample.getvalue(), 'audio/wav')}).json()
        job = self.client.post('/api/transcriptions', json={'artifact_id': item['id']}).json()
        server.save_checkpoint(job['id'], {'offset': 0, 'tokens': []})
        work_file = store.DATA / 'tmp' / f'{job["id"]}.wav'
        work_file.write_bytes(b'an interrupted chunk')
        live_file = store.DATA / 'live' / f'{store.new_id()}.wav'
        live_file.write_bytes(b'an interrupted recording')
        live_file.with_suffix('.json').write_text(json.dumps({'session_id': identity}))
        voice = self.client.post('/api/voices', json={
            'artifact_id': item['id'], 'name': 'Kept voice', 'duration': 3, 'consent': True}).json()
        totals = next(item for item in self.client.get('/api/sessions').json() if item['id'] == identity)
        self.assertEqual(totals['audio_duration_seconds'], 4)
        self.assertEqual(totals['text_word_count'], 5)
        self.assertEqual(totals['text_character_count'], len('One two\nthreeFour\t五'))
        folder = store.DATA / 'artifacts' / item['id']
        self.assertEqual(self.client.delete(f'/api/sessions/{identity}').status_code, 204)
        self.assertEqual(self.client.get(f'/api/sessions/{identity}').status_code, 404)
        self.assertEqual(self.client.get('/api/jobs/' + job['id']).status_code, 404)
        self.assertEqual(self.client.get(f'/api/artifacts/{item["id"]}/audio').status_code, 404)
        self.assertFalse(folder.exists())
        self.assertFalse(server.checkpoint_path(job['id']).exists())
        self.assertFalse(work_file.exists())
        self.assertFalse(live_file.exists())
        self.assertFalse(live_file.with_suffix('.json').exists())
        self.assertEqual(self.client.get(f'/api/voices/{voice["id"]}/audio').status_code, 200)
        self.assertEqual(self.client.get(f'/api/sessions/{other}').status_code, 200)
        self.assertEqual(self.client.delete(f'/api/sessions/{identity}').status_code, 404)

    def test_busy_session_cannot_be_deleted_until_its_operation_finishes(self):
        identity = self.session()
        with server.using_session(identity):
            with server.using_session(identity):
                self.assertEqual(self.client.delete(f'/api/sessions/{identity}').status_code, 409)
            self.assertEqual(server.active_sessions[identity], 1)
        self.assertNotIn(identity, server.active_sessions)
        self.assertEqual(self.client.delete(f'/api/sessions/{identity}').status_code, 204)

    def test_only_end_blocks_can_be_deleted_and_parents_become_deletable(self):
        identity = self.session()
        original = store.artifact(identity, 'text', 'Original', text='A source.')
        child = store.artifact(identity, 'text', 'Edited', text='An edit.', parent_id=original['id'])
        branch = store.artifact(identity, 'text', 'Another edit', text='A branch.', parent_id=original['id'])
        self.assertEqual(self.client.delete(f'/api/artifacts/{original["id"]}').status_code, 409)
        self.assertEqual(self.client.delete(f'/api/artifacts/{child["id"]}').status_code, 204)
        self.assertEqual(self.client.delete(f'/api/artifacts/{original["id"]}').status_code, 409)
        self.assertEqual(self.client.delete(f'/api/artifacts/{branch["id"]}').status_code, 204)
        with server.using_session(identity):
            self.assertEqual(self.client.delete(f'/api/artifacts/{original["id"]}').status_code, 409)
        self.assertEqual(self.client.delete(f'/api/artifacts/{original["id"]}').status_code, 204)
        self.assertEqual(self.client.get(f'/api/sessions/{identity}').json()['artifacts'], [])
        self.assertEqual(self.client.delete(f'/api/artifacts/{original["id"]}').status_code, 404)

    def test_block_deletion_protects_jobs_and_removes_finished_result_references(self):
        identity = self.session()
        sample = io.BytesIO()
        with wave.open(sample, 'wb') as file:
            file.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            file.writeframes(bytes(32000))
        source = self.client.post(f'/api/sessions/{identity}/audio',
                                  files={'file': ('one.wav', sample.getvalue(), 'audio/wav')}).json()
        job = self.client.post('/api/transcriptions', json={'artifact_id': source['id']}).json()
        self.assertEqual(self.client.delete(f'/api/artifacts/{source["id"]}').status_code, 409)
        transcript = store.artifact(identity, 'text', 'Transcript', text='A result.', parent_id=source['id'])
        store.update_job(job['id'], status='completed', result_id=transcript['id'])
        server.save_checkpoint(job['id'], {'offset': 1})
        self.assertEqual(self.client.delete(f'/api/artifacts/{source["id"]}').status_code, 409)
        self.assertEqual(self.client.delete(f'/api/artifacts/{transcript["id"]}').status_code, 204)
        self.assertEqual(self.client.get('/api/jobs/' + job['id']).status_code, 404)
        self.assertFalse(server.checkpoint_path(job['id']).exists())
        self.assertEqual(self.client.delete(f'/api/artifacts/{source["id"]}').status_code, 204)
        self.assertFalse((store.DATA / 'artifacts' / source['id']).exists())

    def test_interrupted_live_audio_is_recovered_once(self):
        identity = self.session()
        recording = store.new_id()
        path = store.DATA / 'live' / f'{recording}.wav'
        sidecar = path.with_suffix('.json')
        sidecar.write_text('{}')
        with wave.open(str(path), 'wb') as file:
            file.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            file.writeframes(bytes(64000))
        item, job = server.finish_live_recording(recording, identity, recovered=True)
        self.assertTrue(item['metadata']['recovered'])
        self.assertFalse(path.exists())
        self.assertFalse(sidecar.exists())
        same_item, same_job = server.finish_live_recording(recording, identity, recovered=True)
        self.assertEqual(item['id'], same_item['id'])
        self.assertEqual(job['id'], same_job['id'])

    def test_subword_tokens_keep_spacing_and_subtitles_keep_times(self):
        segments = audio.tokens_to_segments([
            {'text': ' Hel', 'start': 0, 'end': .2}, {'text': 'lo', 'start': .2, 'end': .4},
            {'text': ' world', 'start': .4, 'end': .8}, {'text': '.', 'start': .8, 'end': .9},
            {'text': ' Again.', 'start': 1.2, 'end': 2}])
        self.assertEqual([s['text'] for s in segments], ['Hello world.', 'Again.'])
        self.assertIn('00:00:01,200 --> 00:00:02,000', audio.subtitles(segments, 'srt'))
        self.assertTrue(audio.subtitles(segments, 'vtt').startswith('WEBVTT'))


if __name__ == '__main__':
    unittest.main()

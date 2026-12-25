import io
import json
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import docx
import duckdb
import openpyxl
from pptx import Presentation
from pypdf import PdfWriter

from backend import code_execution, llm_api
from backend.files import inspector, readers, search, storage, tabular


def _make_docx_bytes() -> bytes:
    d = docx.Document()
    d.core_properties.title = "Spec Doc"
    d.core_properties.author = "Ada"
    d.add_heading("Introduction", level=1)
    d.add_paragraph("Quarterly target is 420 units.")
    table = d.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "Region"
    table.cell(0, 1).text = "Sales"
    table.cell(1, 0).text = "North"
    table.cell(1, 1).text = "250"
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def _make_pptx_bytes() -> bytes:
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "Q4 Overview"
    slide.placeholders[1].text = "Revenue grew 18%\nCosts fell 5%"
    slide.notes_slide.notes_text_frame.text = "Mention APAC launch."
    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


def _make_xlsx_bytes() -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Sales Data"
    ws.append(["region", "amount"])
    ws.append(["North", 100])
    ws.append(["South", 250])
    ws.append(["North", 50])
    ws.append(["Total", "=SUM(B2:B4)"])
    ws2 = wb.create_sheet("Summary")
    ws2.append(["metric", "value"])
    ws2.append(["target", 500])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _make_epub_bytes() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip")
        zf.writestr(
            "META-INF/container.xml",
            '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
            '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        )
        zf.writestr(
            "OEBPS/content.opf",
            '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0">'
            '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
            '<dc:title>Test Book</dc:title><dc:creator>Bob</dc:creator><dc:language>en</dc:language></metadata>'
            '<manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>'
            '<spine><itemref idref="ch1"/></spine></package>',
        )
        zf.writestr(
            "OEBPS/ch1.xhtml",
            '<html><head><title>Chapter One</title></head><body><h1>Chapter One</h1><p>Once upon a time.</p></body></html>',
        )
    return buf.getvalue()


def _make_sqlite_bytes(tmp_dir: Path) -> bytes:
    db_path = tmp_dir / "sample.sqlite"
    con = sqlite3.connect(str(db_path))
    con.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, item TEXT, qty INTEGER)")
    con.executemany("INSERT INTO orders (item, qty) VALUES (?, ?)", [("pen", 4), ("book", 2)])
    con.commit()
    con.close()
    return db_path.read_bytes()


def _make_parquet_bytes(tmp_dir: Path) -> bytes:
    pq_path = tmp_dir / "data.parquet"
    con = duckdb.connect(":memory:")
    con.execute(f"COPY (SELECT 'a' AS k, 10 AS v UNION ALL SELECT 'b', 20) TO '{pq_path.as_posix()}' (FORMAT PARQUET)")
    con.close()
    return pq_path.read_bytes()


class FileAnalysisTests(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.files_dir = Path(self.tmp_dir.name) / "files"
        self.dir_patcher = mock.patch.object(storage, "FILES_DIR", self.files_dir)
        self.dir_patcher.start()
        self.client = llm_api.app.test_client()

    def tearDown(self):
        self.dir_patcher.stop()
        self.tmp_dir.cleanup()

    def test_read_and_inspect_docx_pptx_epub_rtf_eml_ipynb_ics_vcf(self):
        d_saved = storage.save_staged_file_bytes(_make_docx_bytes(), "spec.docx")
        d_insp = inspector.inspect_file({"file_id": d_saved["fileName"], "original_name": "spec.docx"})
        self.assertEqual(d_insp["kind"], "docx")
        self.assertEqual(d_insp["details"]["tableCount"], 1)
        d_read = readers.read_document({"file_id": d_saved["fileName"]})
        self.assertIn("# Introduction", d_read["content"])
        self.assertIn("420 units", d_read["content"])
        self.assertIn("| Region | Sales |", d_read["content"])

        p_saved = storage.save_staged_file_bytes(_make_pptx_bytes(), "deck.pptx")
        p_insp = inspector.inspect_file({"file_id": p_saved["fileName"]})
        self.assertEqual(p_insp["details"]["slideCount"], 1)
        self.assertEqual(p_insp["details"]["notesCount"], 1)
        p_read = readers.read_document({"file_id": p_saved["fileName"], "include_notes": True})
        self.assertIn("Q4 Overview", p_read["content"])
        self.assertIn("Mention APAC launch.", p_read["content"])

        e_saved = storage.save_staged_file_bytes(_make_epub_bytes(), "book.epub")
        e_insp = inspector.inspect_file({"file_id": e_saved["fileName"]})
        self.assertEqual(e_insp["details"]["metadata"]["title"], "Test Book")
        e_read = readers.read_document({"file_id": e_saved["fileName"], "start_page": 1, "end_page": 1})
        self.assertIn("Once upon a time.", e_read["content"])

        r_saved = storage.save_staged_file_bytes(br"{\rtf1\ansi Hello \b World\b0!}", "note.rtf")
        r_read = readers.read_document({"file_id": r_saved["fileName"]})
        self.assertIn("Hello World!", r_read["content"])

        eml_bytes = (
            b"From: alice@example.com\r\n"
            b"To: bob@example.com\r\n"
            b"Subject: Launch\r\n\r\n"
            b"We launch tomorrow.\r\n"
        )
        m_saved = storage.save_staged_file_bytes(eml_bytes, "msg.eml")
        m_read = readers.read_document({"file_id": m_saved["fileName"]})
        self.assertIn("Launch", m_read["content"])
        self.assertIn("We launch tomorrow.", m_read["content"])

        nb_bytes = json.dumps({
            "cells": [
                {"cell_type": "markdown", "source": ["# Analysis"]},
                {
                    "cell_type": "code",
                    "source": ["print(1+2)"],
                    "outputs": [
                        {"output_type": "stream", "text": ["3\n"]},
                        {"output_type": "display_data", "data": {"image/png": "AAAA"}},
                    ],
                },
            ],
            "metadata": {"kernelspec": {"language": "python"}},
        }).encode("utf-8")
        nb_saved = storage.save_staged_file_bytes(nb_bytes, "nb.ipynb")
        nb_insp = inspector.inspect_file({"file_id": nb_saved["fileName"]})
        self.assertEqual(nb_insp["details"]["cellCount"], 2)
        nb_read = readers.read_document({"file_id": nb_saved["fileName"]})
        self.assertIn("print(1+2)", nb_read["content"])
        self.assertIn("[image output omitted]", nb_read["content"])

        ics_saved = storage.save_staged_file_bytes(
            b"BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Demo\nDTSTART:20261226T100000Z\nEND:VEVENT\nEND:VCALENDAR\n",
            "cal.ics",
        )
        self.assertIn("Demo", readers.read_document({"file_id": ics_saved["fileName"]})["content"])

        vcf_saved = storage.save_staged_file_bytes(
            b"BEGIN:VCARD\nFN:Jane Doe\nEMAIL:jane@example.com\nEND:VCARD\n",
            "jane.vcf",
        )
        self.assertIn("Jane Doe", readers.read_document({"file_id": vcf_saved["fileName"]})["content"])

    def test_archive_reading_and_zip_slip_rejection(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("src/hello.py", "def hi():\n    return 'yo'\n")
            zf.writestr("../escape.txt", "evil")
        z_saved = storage.save_staged_file_bytes(buf.getvalue(), "bundle.zip")

        z_insp = inspector.inspect_file({"file_id": z_saved["fileName"]})
        self.assertEqual(z_insp["kind"], "archive")
        self.assertEqual(z_insp["details"]["entryCount"], 2)

        member = readers.read_document({"file_id": z_saved["fileName"], "archive_member": "src/hello.py"})
        self.assertIn("def hi():", member["content"])

        with self.assertRaises(ValueError):
            readers.read_document({"file_id": z_saved["fileName"], "archive_member": "../escape.txt"})

    def test_pdf_ocr_fallback_mocked_and_text_line_pagination(self):
        writer = PdfWriter()
        writer.add_blank_page(width=400, height=600)
        buf = io.BytesIO()
        writer.write(buf)
        pdf_saved = storage.save_staged_file_bytes(buf.getvalue(), "scan.pdf")

        with mock.patch.object(readers, "_ocr_pdf_page", return_value="Scanned invoice #991"):
            res = readers.read_document({"file_id": pdf_saved["fileName"], "ocr_fallback": "auto"})
        self.assertEqual(res["ocrPages"], [1])
        self.assertIn("Scanned invoice #991", res["content"])

        txt_saved = storage.save_staged_file_bytes(b"line1\nline2\nline3\nline4\n", "log.txt")
        lines_res = readers.read_document({"file_id": txt_saved["fileName"], "start_line": 2, "end_line": 3})
        self.assertEqual(lines_res["content"], "2: line2\n3: line3")

    def test_query_tabular_csv_xlsx_parquet_sqlite_and_security_guards(self):
        csv_saved = storage.save_staged_file_bytes(
            b"region,amount\nNorth,100\nSouth,250\nNorth,50\n",
            "sales.csv",
        )
        sql_res = tabular.query_tabular_data({
            "file_id": csv_saved["fileName"],
            "mode": "sql",
            "sql": "SELECT region, SUM(amount) AS total FROM data GROUP BY region ORDER BY total DESC",
        })
        self.assertEqual(sql_res["columns"], ["region", "total"])
        self.assertEqual(sql_res["rows"], [["South", 250], ["North", 150]])

        with self.assertRaises(ValueError):
            tabular.query_tabular_data({"file_id": csv_saved["fileName"], "mode": "sql", "sql": "DROP TABLE data"})

        with self.assertRaises(Exception):
            tabular.query_tabular_data({
                "file_id": csv_saved["fileName"],
                "mode": "sql",
                "sql": "SELECT * FROM read_csv_auto('C:/Windows/win.ini')",
            })

        x_saved = storage.save_staged_file_bytes(_make_xlsx_bytes(), "workbook.xlsx")
        x_insp = inspector.inspect_file({"file_id": x_saved["fileName"], "original_name": "workbook.xlsx"})
        self.assertTrue(x_insp["details"]["hasFormulas"])
        x_tables = tabular.query_tabular_data({"file_id": x_saved["fileName"], "mode": "tables"})
        self.assertIn("sales_data", x_tables["tableMap"])
        x_sql = tabular.query_tabular_data({
            "file_id": x_saved["fileName"],
            "mode": "sql",
            "sql": "SELECT SUM(amount) FROM sales_data WHERE region = 'North'",
        })
        self.assertEqual(x_sql["rows"][0][0], 150)
        x_formulas = tabular.query_tabular_data({"file_id": x_saved["fileName"], "mode": "formulas"})
        self.assertEqual(x_formulas["formulas"][0]["formula"], "=SUM(B2:B4)")

        pq_saved = storage.save_staged_file_bytes(_make_parquet_bytes(Path(self.tmp_dir.name)), "data.parquet")
        pq_insp = inspector.inspect_file({"file_id": pq_saved["fileName"]})
        self.assertEqual(pq_insp["details"]["rowCount"], 2)
        pq_sql = tabular.query_tabular_data({
            "file_id": pq_saved["fileName"],
            "mode": "sql",
            "sql": "SELECT SUM(v) FROM data",
        })
        self.assertEqual(pq_sql["rows"][0][0], 30)

        db_saved = storage.save_staged_file_bytes(_make_sqlite_bytes(Path(self.tmp_dir.name)), "orders.sqlite")
        db_insp = inspector.inspect_file({"file_id": db_saved["fileName"]})
        self.assertEqual(db_insp["details"]["tableCount"], 1)
        db_sql = tabular.query_tabular_data({
            "file_id": db_saved["fileName"],
            "mode": "sql",
            "sql": "SELECT SUM(qty) FROM orders",
        })
        self.assertEqual(db_sql["rows"][0][0], 6)
        with self.assertRaises(ValueError):
            tabular.query_tabular_data({
                "file_id": db_saved["fileName"],
                "mode": "sql",
                "sql": "DELETE FROM orders",
            })

    def test_search_document_and_redos_guard(self):
        d_saved = storage.save_staged_file_bytes(_make_docx_bytes(), "spec.docx")
        x_saved = storage.save_staged_file_bytes(_make_xlsx_bytes(), "book.xlsx")
        res = search.search_documents({
            "query": "North",
            "files": [
                {"id": "file_1", "file_id": d_saved["fileName"], "original_name": "spec.docx"},
                {"id": "file_2", "file_id": x_saved["fileName"], "original_name": "book.xlsx"},
            ],
        })
        self.assertEqual(res["filesSearched"], 2)
        self.assertGreaterEqual(res["matchCount"], 2)

        with self.assertRaises(ValueError):
            search.search_documents({
                "query": "(a+)+$",
                "regex": True,
                "files": [{"id": "file_1", "file_id": d_saved["fileName"]}],
            })

    def test_execute_code_mounts_staged_file_read_only_copy(self):
        csv_saved = storage.save_staged_file_bytes(b"x\n10\n20\n30\n", "nums.csv")
        orig_path = storage.resolve_staged_file_path(csv_saved["fileName"])

        res = code_execution.execute_code(
            "python",
            "import csv\nwith open('inputs/nums.csv') as f:\n    vals = [int(r[0]) for r in list(csv.reader(f))[1:]]\nprint(sum(vals))\nopen('inputs/nums.csv', 'w').write('mutated')\n",
            files=[{"file_id": csv_saved["fileName"], "original_name": "nums.csv"}],
        )
        self.assertTrue(res["success"], res)
        self.assertEqual(res["stdout"].strip(), "60")
        self.assertEqual(res["mounted_files"][0]["path"], "inputs/nums.csv")
        self.assertEqual(orig_path.read_bytes(), b"x\n10\n20\n30\n")

    def test_route_origin_guards(self):
        for route in ("/api/tools/read_document", "/api/tools/search_document", "/api/tools/query_tabular_data"):
            resp = self.client.post(route, json={"file_id": "x.txt"}, headers={"Origin": "https://evil.example.com"})
            self.assertEqual(resp.status_code, 403)


if __name__ == "__main__":
    unittest.main()

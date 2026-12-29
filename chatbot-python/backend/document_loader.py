from pathlib import Path
from pypdf import PdfReader
from docx import Document

from backend.config import DOCUMENTS_PATH


SUPPORTED_EXTENSIONS = {".txt", ".pdf", ".docx"}


def load_txt(file_path: Path) -> str:
    return file_path.read_text(encoding="utf-8", errors="ignore")


def load_pdf(file_path: Path) -> str:
    reader = PdfReader(str(file_path))

    pages = []

    for page_number, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""

        if text.strip():
            pages.append(
                f"[Page {page_number}]\n{text}"
            )

    return "\n\n".join(pages)


def load_docx(file_path: Path) -> str:
    document = Document(str(file_path))

    paragraphs = [
        paragraph.text
        for paragraph in document.paragraphs
        if paragraph.text.strip()
    ]

    return "\n".join(paragraphs)


def load_document(file_path: Path) -> str:
    extension = file_path.suffix.lower()

    if extension == ".txt":
        return load_txt(file_path)

    if extension == ".pdf":
        return load_pdf(file_path)

    if extension == ".docx":
        return load_docx(file_path)

    raise ValueError(
        f"Unsupported document format: {extension}"
    )


def load_all_documents():
    documents = []

    for file_path in DOCUMENTS_PATH.rglob("*"):
        if not file_path.is_file():
            continue

        if file_path.suffix.lower() not in SUPPORTED_EXTENSIONS:
            continue

        try:
            content = load_document(file_path)

            if content.strip():
                documents.append({
                    "content": content,
                    "source": file_path.name,
                    "file_path": str(file_path)
                })

        except Exception as error:
            print(f"Could not load {file_path.name}: {error}")

    return documents


if __name__ == "__main__":
    loaded_documents = load_all_documents()

    print("\n========== DOCUMENT LOADER TEST ==========")
    print("Documents directory:", DOCUMENTS_PATH)
    print("Documents found:", len(loaded_documents))

    for document in loaded_documents:
        print(
            f"- {document['source']} "
            f"({len(document['content'])} characters)"
        )

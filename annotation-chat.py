from typing import List
from bs4 import BeautifulSoup
import re
import tkinter as tk
from tkinter import scrolledtext, messagebox


def charger_html(fichier: str):
    with open(fichier, "r", encoding="utf-8") as f:
        return BeautifulSoup(f, "html.parser")


def nettoyer_html(soup: BeautifulSoup):
    # Supprimer les notes de bas de page
    for span in soup.find_all("span", class_=re.compile("s[0-9]")):
        span.decompose()
    return soup


def segmenter_articles(soup: BeautifulSoup):
    articles: List[str] = []
    current_article = []

    for element in soup.find_all("p"):
        # Extraire le contenu textuel et les balises utiles
        content_str = "".join(str(child) for child in element.children)
        if not content_str:
            continue

        # Si l'élément contient un <b>, c'est le début d'un nouvel article
        if element.find("b"):
            if current_article:  # Sauvegarder l'article précédent
                articles.append("".join(current_article))
                current_article = []
            current_article.append(content_str)
        else:
            current_article.append(content_str)

    # Ajouter le dernier article
    if current_article:
        articles.append("".join(current_article))

    return articles


def annoter_article(article_html: str):
    soup_article = BeautifulSoup(article_html, "html.parser")

    # Annoter les mots bretons
    for i, b in enumerate(soup_article.find_all("b")):
        b["lang"] = "br"
        if i != 0:
            b_text = b.get_text()
            if b_text[0] == "-" or len(b_text) <= 3:
                b["class"] = "terminaison"

    # Annoter les catégories grammaticales
    for i in soup_article.find_all("i"):
        text = i.get_text()
        if re.search(
            r"prép\.|m\.|f\.|adv\.|v\.|n\.|adj\.|pl\.|fém\.|radical|infinitif|part\. passé",
            text,
            re.IGNORECASE,
        ):
            i["class"] = "gram"
        else:
            i["lang"] = "br"

    return str(soup_article)


class AnnotationApp:
    def __init__(self, root: tk.Tk, articles: List[str]):
        self.root = root
        self.articles = articles
        self.current_index = 0
        self.annotated_articles: List[str] = []

        # Interface
        self.text_widget = scrolledtext.ScrolledText(
            root, wrap=tk.WORD, width=80, height=20
        )
        self.text_widget.pack(padx=10, pady=10)
        self.text_widget.tag_config("breton", background="lightblue")
        self.text_widget.tag_config("gram", background="lightgreen")
        self.text_widget.tag_config("exemple", background="salmon")
        self.text_widget.tag_config("terminaison", background="lightyellow")

        self.btn_valider = tk.Button(root, text="Valider", command=self.valider_article)
        self.btn_valider.pack(pady=5)

        self.btn_corriger = tk.Button(
            root, text="Corriger manuellement", command=self.corriger_article
        )
        self.btn_corriger.pack(pady=5)

        self.afficher_article()

    def afficher_article(self):
        if self.current_index < len(self.articles):
            article_html = self.articles[self.current_index]
            article_annote = annoter_article(article_html)
            self.current_article = article_annote

            # Effacer le widget
            self.text_widget.delete(1.0, tk.END)

            # Parser l'article annoté
            soup = BeautifulSoup(article_annote, "html.parser")

            # Insérer le texte avec les tags de surlignage
            for element in soup.contents:
                if element.name == "b" and element.has_attr("lang"):
                    self.text_widget.insert(
                        tk.END,
                        element.get_text(),
                        (
                            "terminaison"
                            if "class" in element.attrs
                            and element["class"] == "terminaison"
                            else "breton"
                        ),
                    )
                elif (
                    element.name == "i"
                    and "class" in element.attrs
                    and "gram" in element["class"]
                ):
                    self.text_widget.insert(tk.END, element.get_text(), "gram")
                elif element.name == "i" and element.has_attr("lang"):
                    self.text_widget.insert(tk.END, element.get_text(), "exemple")
                elif isinstance(element, str) and element:
                    self.text_widget.insert(tk.END, element)
                elif hasattr(element, "contents"):
                    for sub_element in element.contents:
                        if sub_element.name == "b" and sub_element.has_attr("lang"):
                            self.text_widget.insert(
                                tk.END, sub_element.get_text(), "breton"
                            )
                        elif (
                            sub_element.name == "i"
                            and "class" in sub_element.attrs
                            and "gram" in sub_element["class"]
                        ):
                            self.text_widget.insert(
                                tk.END, sub_element.get_text(), "gram"
                            )
                        elif sub_element.name == "i" and sub_element.has_attr("lang"):
                            self.text_widget.insert(
                                tk.END, sub_element.get_text(), "exemple"
                            )
                        elif isinstance(sub_element, str) and sub_element:
                            self.text_widget.insert(tk.END, sub_element)

            self.text_widget.insert(tk.END, "\n\n")
        else:
            messagebox.showinfo("Fin", "Tous les articles ont été annotés !")
            self.sauvegarder_articles()

    def valider_article(self):
        self.annotated_articles.append(self.current_article)
        self.current_index += 1
        self.afficher_article()

    def corriger_article(self):
        correction_window = tk.Toplevel(self.root)
        correction_window.title("Correction manuelle")

        text_correction = scrolledtext.ScrolledText(
            correction_window, wrap=tk.WORD, width=80, height=20
        )
        text_correction.pack(padx=10, pady=10)
        text_correction.insert(tk.END, self.current_article)

        def appliquer_correction():
            self.articles[self.current_index] = self.current_article = (
                text_correction.get(1.0, tk.END).strip()
            )
            correction_window.destroy()
            self.afficher_article()  # Recharger l'article corrigé

        btn_appliquer = tk.Button(
            correction_window, text="Appliquer", command=appliquer_correction
        )
        btn_appliquer.pack(pady=5)

    def sauvegarder_articles(self):
        with open("dico_annote.html", "w", encoding="utf-8") as f:
            for i, article in enumerate(self.annotated_articles, 1):
                f.write(f'<article id="{i}">\n{article}\n</article>\n\n')
        messagebox.showinfo(
            "Sauvegarde", "Articles annotés sauvegardés dans 'dico_annote.html'."
        )


def main():
    # Charger et nettoyer le HTML
    soup = charger_html("DBFV-converted.html")
    soup = nettoyer_html(soup)

    # Segmenter en articles
    articles = segmenter_articles(soup)

    # Lancer l'interface graphique
    root = tk.Tk()
    root.title("Annotation du dictionnaire breton")
    app = AnnotationApp(root, articles)
    root.mainloop()


if __name__ == "__main__":
    main()

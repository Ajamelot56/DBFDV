import streamlit as st
from bs4 import BeautifulSoup
from bs4.element import Tag, PageElement, NavigableString


@st.cache_resource
def lén_en_diksionér():
    souben = BeautifulSoup(open("./DBFV-converted.html", "r").read(), "html.parser")
    oenseu = souben.find_all("p")
    return oenseu


def tam_tikédennet(tam: PageElement, tikéden: str):
    if isinstance(tam, Tag):
        if tam.has_attr("class"):
            tam["class"].append(tikéden)
        else:
            tam["class"] = tikéden
        return tam

    tam_neùé = BeautifulSoup().new_tag("span")
    st.write(tam)
    tam_neùé["class"] = tikéden
    tam_neùé.string = str(tam)
    st.write(tam_neùé)
    return tam_neùé


oenseu = lén_en_diksionér()
fichen_disoh = open("disoh.html", "w")

if "i" not in st.session_state:
    st.session_state.i = 0
if "j" not in st.session_state:
    st.session_state.j = 0

with st.sidebar:
    tammeu = list(oenseu[st.session_state.i].children)
    if st.button("Ardran"):
        st.session_state.j -= 1
    if st.button("Ér raug"):
        st.session_state.j += 1
    if st.button("Titr"):
        tammeu[st.session_state.j] = tam_tikédennet(tammeu[st.session_state.j], "titr")
        st.session_state.j += 1
    if st.session_state.j >= len(tammeu):
        st.session_state.i += 1
        st.session_state.j = 0
    elif st.session_state.j < 0:
        st.session_state.i -= 1
        st.session_state.j = len(tammeu) - 1

tammeu = list(oenseu[st.session_state.i].children)
st.html(oenseu[st.session_state.i - 1])
st.html(
    "".join(str(tam) for tam in tammeu[: st.session_state.j])
    + "<mark>"
    + str(tammeu[st.session_state.j])
    + "</mark>"
    + "".join(str(tam) for tam in tammeu[st.session_state.j + 1 :])
)
st.html(oenseu[st.session_state.i + 1])
